import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SceneImageReference } from "../../src/data/authoringApi";
import type { UploadedImage } from "../../src/data/imageRuns";
import {
  prepareSceneImage,
  restoreSceneImage,
  uploadSceneImage,
} from "../../src/data/sceneImages";

// Keep test-only Node globals outside the browser application's type contract.
const { webcrypto } = await vi.importActual<{ webcrypto: Crypto }>(
  "node:crypto",
);

const api = vi.hoisted(() => ({ request: vi.fn(), upload: vi.fn() }));
vi.mock("../../src/data/authoringApi", () => ({ request: api.request }));
vi.mock("../../src/data/imageRuns", () => ({
  imageRuns: { upload: api.upload },
  mediaImageUrl: (id: string) => `/api/authoring/media/${id}/image`,
}));

// Network and decoding are controlled; these tests do not assess model accuracy.
const originalURL = URL;
const normalizedBytes = new Uint8Array([7, 8, 9]);
const revoke = vi.fn();
const create = vi.fn(() => "blob:verified-original");
const fetchImage = vi.fn();
let decodedWidth = 640;
let decodedHeight = 480;
let reference: SceneImageReference;
let metadata: UploadedImage;
const signal = () => new AbortController().signal;
async function sha256(bytes: Uint8Array) {
  const digest = await webcrypto.subtle.digest("SHA-256", bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
function fileOf(type = "image/png") {
  const bytes = new Uint8Array([1, 2, 3]);
  const file = new File([bytes], "source.png", { type });
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => bytes.buffer,
  });
  return file;
}
beforeEach(async () => {
  vi.clearAllMocks();
  decodedWidth = 640;
  decodedHeight = 480;
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "URL",
    class extends originalURL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      get naturalWidth() {
        return decodedWidth;
      }
      get naturalHeight() {
        return decodedHeight;
      }
      async decode() {}
    },
  );
  vi.stubGlobal("fetch", fetchImage);
  reference = {
    media_id: `media_${"1".repeat(32)}`,
    sha256: await sha256(new Uint8Array([1, 2, 3])),
    pixel_image_sha256: await sha256(normalizedBytes),
    width: 640,
    height: 480,
    name: "source.png",
  };
  metadata = { ...reference, bytes: 3 };
  api.request.mockResolvedValue(metadata);
  api.upload.mockResolvedValue(metadata);
  fetchImage.mockResolvedValue({
    ok: true,
    arrayBuffer: async () => normalizedBytes.buffer,
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("scene image data boundaries", () => {
  it("hashes the selected file and uploads one reference with its plain filename", async () => {
    const file = fileOf();
    const preview = await prepareSceneImage(file);
    expect(preview).toEqual({
      url: "blob:verified-original",
      hash: reference.sha256,
      width: 640,
      height: 480,
      name: "source.png",
    });
    const abort = signal();
    await expect(uploadSceneImage(file, preview, abort)).resolves.toEqual(
      reference,
    );
    expect(api.upload).toHaveBeenCalledExactlyOnceWith(file, abort);
    expect(api.request).not.toHaveBeenCalled();
  });

  it.each(["image/gif", "text/plain"])(
    "rejects unsupported %s without upload or decoding",
    async (type) => {
      await expect(prepareSceneImage(fileOf(type))).rejects.toThrow(
        /PNG、JPEG或WebP/,
      );
      expect(create).not.toHaveBeenCalled();
      expect(api.upload).not.toHaveBeenCalled();
    },
  );

  it("rejects an empty image before creating a preview", async () => {
    await expect(
      prepareSceneImage(new File([], "empty.png", { type: "image/png" })),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it("releases an invalid decoded image instead of returning a usable preview", async () => {
    decodedWidth = 0;
    await expect(prepareSceneImage(fileOf())).rejects.toThrow(
      /无法解码或尺寸无效/,
    );
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:verified-original");
  });

  it.each([
    ["original hash", { sha256: "f".repeat(64) }],
    ["dimensions", { width: 1280 }],
    ["invalid media id", { media_id: "../elsewhere" }],
    ["invalid pixel hash", { pixel_image_sha256: "bad" }],
  ])(
    "does not attach upload metadata with %s mismatch",
    async (_reason, patch) => {
      api.upload.mockResolvedValue({ ...metadata, ...patch });
      const preview = await prepareSceneImage(fileOf());
      await expect(
        uploadSceneImage(fileOf(), preview, signal()),
      ).rejects.toThrow(/未关联到技能/);
    },
  );

  it("restores only the exact normalized bytes and saved dimensions without uploading", async () => {
    const abort = signal();
    await expect(restoreSceneImage(reference, abort)).resolves.toEqual({
      url: "blob:verified-original",
      hash: reference.sha256,
      width: 640,
      height: 480,
      name: "source.png",
      source: reference,
    });
    expect(api.request).toHaveBeenCalledExactlyOnceWith(
      `/media/${reference.media_id}`,
      undefined,
      "GET",
      abort,
    );
    expect(fetchImage).toHaveBeenCalledExactlyOnceWith(
      `/api/authoring/media/${reference.media_id}/image`,
      { signal: abort, cache: "no-store" },
    );
    expect(api.upload).not.toHaveBeenCalled();
  });

  it.each([
    ["media id", { media_id: `media_${"2".repeat(32)}` }],
    ["original hash", { sha256: "b".repeat(64) }],
    ["pixel hash", { pixel_image_sha256: "c".repeat(64) }],
    ["width", { width: 1280 }],
    ["height", { height: 720 }],
  ])(
    "rejects mismatched saved %s before requesting any image or fallback",
    async (_reason, patch) => {
      api.request.mockResolvedValue({ ...metadata, ...patch });
      await expect(restoreSceneImage(reference, signal())).rejects.toThrow(
        /校验信息不一致/,
      );
      expect(fetchImage).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(api.upload).not.toHaveBeenCalled();
    },
  );

  it("rejects corrupt normalized image bytes before decoding", async () => {
    fetchImage.mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new Uint8Array([0]).buffer,
    });
    await expect(restoreSceneImage(reference, signal())).rejects.toThrow(
      /文件校验失败/,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("revokes a decoded file whose dimensions differ from saved metadata", async () => {
    decodedWidth = 800;
    await expect(restoreSceneImage(reference, signal())).rejects.toThrow(
      /尺寸与保存信息不一致/,
    );
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:verified-original");
  });

  it("keeps missing metadata and missing file errors explicit without a fallback", async () => {
    api.request.mockRejectedValueOnce(Error("not found"));
    await expect(restoreSceneImage(reference, signal())).rejects.toThrow(
      "not found",
    );
    expect(fetchImage).not.toHaveBeenCalled();
    fetchImage.mockResolvedValueOnce({ ok: false });
    await expect(restoreSceneImage(reference, signal())).rejects.toThrow(
      /无法读取/,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("blocks a path-like media id before any network request", async () => {
    await expect(
      restoreSceneImage({ ...reference, media_id: "../../outside" }, signal()),
    ).rejects.toThrow(/引用无效/);
    expect(api.request).not.toHaveBeenCalled();
    expect(fetchImage).not.toHaveBeenCalled();
  });
});
