import { useState } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AuthoringScene,
  SceneImageReference,
} from "../../src/data/authoringApi";
import type { SceneImagePreview } from "../../src/data/sceneImages";
import { useSceneImage } from "../../src/hooks/useSceneImage";

const media = vi.hoisted(() => ({
  prepare: vi.fn(),
  upload: vi.fn(),
  restore: vi.fn(),
}));
vi.mock("../../src/data/sceneImages", () => ({
  prepareSceneImage: media.prepare,
  uploadSceneImage: media.upload,
  restoreSceneImage: media.restore,
}));

const originalURL = URL;
const revoke = vi.fn();
const source = (digit = "1"): SceneImageReference => ({
  media_id: `media_${digit.repeat(32)}`,
  sha256: "a".repeat(64),
  pixel_image_sha256: "b".repeat(64),
  width: 640,
  height: 480,
  name: "chosen.png",
});
const preview = (
  url = "blob:chosen",
  saved?: SceneImageReference,
): SceneImagePreview => ({
  url,
  hash: "a".repeat(64),
  width: 640,
  height: 480,
  name: "chosen.png",
  ...(saved ? { source: saved } : {}),
});
const scene = (id = "scene", saved?: SceneImageReference): AuthoringScene => ({
  scene_profile_id: id,
  display_name: id,
  collections: [],
  ...(saved ? { media_fingerprint: saved.sha256, source_image: saved } : {}),
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
const file = () =>
  new File(["controlled image"], "chosen.png", { type: "image/png" });
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "URL",
    class extends originalURL {
      static revokeObjectURL = revoke;
    },
  );
  media.prepare.mockResolvedValue(preview());
  media.upload.mockResolvedValue(source());
  media.restore.mockImplementation(async (saved: SceneImageReference) =>
    preview(`blob:${saved.media_id}`, saved),
  );
});
afterEach(() => vi.unstubAllGlobals());

// All media services are mocked: this suite validates asynchronous authoring
// state, draft attachment, and object URL ownership, not visual/model quality.
describe("useSceneImage persisted-source lifecycle", () => {
  it("restores a saved reference without an edit, upload, or pending user change", async () => {
    const saved = source(),
      doc = scene("one", saved),
      before = structuredClone(doc);
    const attach = vi.fn(() => true),
      pending = vi.fn();
    const view = renderHook(() =>
      useSceneImage({ scene: doc, attach, onPending: pending }),
    );
    await waitFor(() => expect(view.result.current.restoring).toBe(false));
    expect(view.result.current.preview?.source).toEqual(saved);
    expect(view.result.current.notice).toContain("查看不会重新推理");
    expect(attach).not.toHaveBeenCalled();
    expect(media.upload).not.toHaveBeenCalled();
    expect(media.prepare).not.toHaveBeenCalled();
    expect(pending).not.toHaveBeenCalledWith(true);
    expect(doc).toEqual(before);
  });

  it.each([
    ["normalized hash", { pixel_image_sha256: "c".repeat(64) }],
    ["width", { width: 800 }],
    ["height", { height: 600 }],
    ["filename", { name: "renamed.png" }],
  ])(
    "revalidates a changed %s even when media id and original hash match the current preview",
    async (_field, patch) => {
      const original = source(),
        updated = { ...original, ...patch },
        restored = deferred<SceneImagePreview>(),
        attach = vi.fn(() => true);
      const view = renderHook(
        ({ current }) => useSceneImage({ scene: current, attach }),
        { initialProps: { current: scene("same-scene", original) } },
      );
      await waitFor(() =>
        expect(view.result.current.preview?.source).toEqual(original),
      );
      media.restore.mockReturnValueOnce(restored.promise);
      view.rerender({ current: scene("same-scene", updated) });
      expect(updated.media_id).toBe(original.media_id);
      expect(updated.sha256).toBe(original.sha256);
      expect(media.restore).toHaveBeenCalledTimes(2);
      expect(media.restore.mock.calls[1][0]).toEqual(updated);
      expect(view.result.current.restoring).toBe(true);
      expect(view.result.current.preview).toBeNull();
      await act(async () =>
        restored.resolve({
          ...preview("blob:revalidated", updated),
          width: updated.width,
          height: updated.height,
          name: updated.name,
        }),
      );
      expect(view.result.current.preview?.source).toEqual(updated);
      expect(view.result.current.preview?.url).toBe("blob:revalidated");
      expect(view.result.current.restoring).toBe(false);
      expect(revoke).toHaveBeenCalledWith(`blob:${original.media_id}`);
      expect(attach).not.toHaveBeenCalled();
      expect(media.upload).not.toHaveBeenCalled();
    },
  );

  it("retains the saved reference and geometry when restore fails instead of showing a substitute", async () => {
    const doc = scene("one", source());
    doc.collections = [
      {
        requirement_id: "area",
        completed: true,
        items: [
          {
            resource_id: "first",
            resource_type: "region",
            display_name: "区域",
            semantic_role: "user_defined",
            geometry: {
              points: [
                [0, 0],
                [1, 0],
                [1, 1],
              ],
            },
          },
        ],
      },
    ];
    const before = structuredClone(doc),
      attach = vi.fn(() => true);
    media.restore.mockRejectedValueOnce(Error("metadata hash mismatch"));
    const { result } = renderHook(() => useSceneImage({ scene: doc, attach }));
    await waitFor(() =>
      expect(result.current.error).toContain("标注和配置仍保留"),
    );
    expect(result.current.preview).toBeNull();
    expect(result.current.restoring).toBe(false);
    expect(doc).toEqual(before);
    expect(attach).not.toHaveBeenCalled();
    expect(media.prepare).not.toHaveBeenCalled();
    expect(media.upload).not.toHaveBeenCalled();
  });

  it("ignores and revokes an old scene response even if its service ignores cancellation", async () => {
    const old = deferred<SceneImagePreview>(),
      newer = deferred<SceneImagePreview>();
    const first = source("1"),
      second = source("2"),
      attach = vi.fn(() => true);
    media.restore
      .mockReturnValueOnce(old.promise)
      .mockReturnValueOnce(newer.promise);
    const view = renderHook(
      ({ current }) => useSceneImage({ scene: current, attach }),
      {
        initialProps: { current: scene("first", first) },
      },
    );
    const firstSignal = media.restore.mock.calls[0][1] as AbortSignal;
    view.rerender({ current: scene("second", second) });
    expect(firstSignal.aborted).toBe(true);
    await act(async () => newer.resolve(preview("blob:second", second)));
    expect(view.result.current.preview?.url).toBe("blob:second");
    await act(async () => old.resolve(preview("blob:first", first)));
    expect(view.result.current.preview?.url).toBe("blob:second");
    expect(view.result.current.error).toBe("");
    expect(revoke).toHaveBeenCalledWith("blob:first");
    expect(revoke).not.toHaveBeenCalledWith("blob:second");
    expect(attach).not.toHaveBeenCalled();
  });

  it("does not show an obsolete restore error after changing scenes", async () => {
    const old = deferred<SceneImagePreview>();
    media.restore.mockReturnValueOnce(old.promise);
    const attach = vi.fn(() => true);
    const view = renderHook(
      ({ current }) => useSceneImage({ scene: current, attach }),
      {
        initialProps: { current: scene("old", source()) },
      },
    );
    view.rerender({ current: scene("new") });
    await act(async () => old.reject(Error("late missing image")));
    expect(view.result.current.preview).toBeNull();
    expect(view.result.current.error).toBe("");
    expect(view.result.current.restoring).toBe(false);
  });

  it("keeps a failed upload pending until retry attaches the exact source to the selected scene", async () => {
    media.upload.mockRejectedValueOnce(Error("local upload unavailable"));
    const attach = vi.fn(() => true),
      busy = vi.fn(),
      pending = vi.fn(),
      chosen = file();
    const { result } = renderHook(() =>
      useSceneImage({
        scene: scene(),
        attach,
        onBusy: busy,
        onPending: pending,
      }),
    );
    await act(async () => {
      await result.current.load(chosen);
    });
    expect(result.current.failedFile).toBe(chosen);
    expect(result.current.error).toContain("原图尚未关联成功");
    expect(result.current.uploading).toBe(false);
    expect(busy).toHaveBeenLastCalledWith(false);
    expect(pending).toHaveBeenLastCalledWith(true);
    expect(attach).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.retry();
    });
    expect(media.upload).toHaveBeenCalledTimes(2);
    expect(attach).toHaveBeenCalledExactlyOnceWith(source(), "scene");
    expect(result.current.preview?.source).toEqual(source());
    expect(result.current.failedFile).toBeNull();
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(result.current.error).toBe("");
  });

  it.each(["discard", "assign to new scene"])(
    "keeps an uploaded but unassigned selection pending until the user chooses to %s",
    async (action) => {
      const uploaded = source("2"),
        attach = vi.fn(() => false),
        pending = vi.fn();
      media.upload.mockResolvedValueOnce(uploaded);
      const view = renderHook(
        ({ current }) =>
          useSceneImage({ scene: current, attach, onPending: pending }),
        { initialProps: { current: scene("original") } },
      );
      await act(async () => {
        await view.result.current.load(file());
      });
      expect(attach).toHaveBeenCalledExactlyOnceWith(uploaded, "original");
      expect(view.result.current.uploading).toBe(false);
      expect(view.result.current.unassigned).toBe(true);
      expect(view.result.current.failedFile).toBeNull();
      expect(view.result.current.preview?.source).toEqual(uploaded);
      expect(pending).toHaveBeenLastCalledWith(true);
      expect(view.result.current.notice).toContain("没有覆盖原场景");

      if (action === "discard") {
        act(() => view.result.current.reload());
        await waitFor(() => expect(view.result.current.preview).toBeNull());
        expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:chosen");
      } else {
        view.rerender({ current: scene("new-scene", uploaded) });
        await waitFor(() => expect(view.result.current.unassigned).toBe(false));
        expect(view.result.current.preview?.url).toBe("blob:chosen");
        expect(view.result.current.preview?.source).toEqual(uploaded);
        expect(revoke).not.toHaveBeenCalled();
      }
      expect(view.result.current.unassigned).toBe(false);
      expect(view.result.current.failedFile).toBeNull();
      expect(pending).toHaveBeenLastCalledWith(false);
      expect(media.prepare).toHaveBeenCalledTimes(1);
      expect(media.upload).toHaveBeenCalledTimes(1);
      expect(media.restore).not.toHaveBeenCalled();
      expect(attach).toHaveBeenCalledTimes(1);
    },
  );

  it("abandons a failed selection without changing the draft and releases its preview", async () => {
    media.upload.mockRejectedValueOnce(Error("offline"));
    const attach = vi.fn(() => true),
      pending = vi.fn();
    const { result } = renderHook(() =>
      useSceneImage({ scene: scene(), attach, onPending: pending }),
    );
    await act(async () => {
      await result.current.load(file());
    });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.failedFile).toBeNull());
    expect(result.current.preview).toBeNull();
    expect(result.current.error).toBe("");
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(attach).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledWith("blob:chosen");
  });

  it("restores the previously saved image when an unsuccessful replacement is abandoned", async () => {
    const saved = source(),
      current = scene("original", saved),
      before = structuredClone(current);
    const attach = vi.fn(() => true),
      pending = vi.fn();
    media.upload.mockRejectedValueOnce(Error("replacement unavailable"));
    const { result } = renderHook(() =>
      useSceneImage({ scene: current, attach, onPending: pending }),
    );
    await waitFor(() => expect(result.current.preview?.source).toEqual(saved));
    await act(async () => {
      await result.current.load(file());
    });
    expect(result.current.preview?.url).toBe("blob:chosen");
    expect(pending).toHaveBeenLastCalledWith(true);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.preview?.source).toEqual(saved));
    expect(result.current.preview?.url).toBe(`blob:${saved.media_id}`);
    expect(result.current.failedFile).toBeNull();
    expect(result.current.error).toBe("");
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(attach).not.toHaveBeenCalled();
    expect(current).toEqual(before);
    expect(media.restore).toHaveBeenCalledTimes(2);
    expect(revoke).toHaveBeenCalledWith("blob:chosen");
  });

  it("retries reading an unavailable saved image only after an explicit reload", async () => {
    media.restore.mockRejectedValueOnce(Error("file temporarily missing"));
    const attach = vi.fn(() => true),
      saved = source();
    const { result } = renderHook(() =>
      useSceneImage({ scene: scene("one", saved), attach }),
    );
    await waitFor(() =>
      expect(result.current.error).toContain("无法读取或校验失败"),
    );
    expect(media.restore).toHaveBeenCalledTimes(1);
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.preview?.source).toEqual(saved));
    expect(result.current.error).toBe("");
    expect(media.restore).toHaveBeenCalledTimes(2);
    expect(media.upload).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it("does not revoke a local URL when upload adds its source and the draft rerenders", async () => {
    const uploading = deferred<SceneImageReference>();
    media.upload.mockReturnValueOnce(uploading.promise);
    const attached = vi.fn();
    const view = renderHook(() => {
      const [current, setCurrent] = useState(scene());
      return useSceneImage({
        scene: current,
        attach: (saved, id) => {
          attached(saved, id);
          setCurrent({
            ...current,
            media_fingerprint: saved.sha256,
            source_image: saved,
          });
          return true;
        },
      });
    });
    let loading!: Promise<void>;
    act(() => {
      loading = view.result.current.load(file());
    });
    await waitFor(() =>
      expect(view.result.current.preview?.url).toBe("blob:chosen"),
    );
    expect(view.result.current.preview?.source).toBeUndefined();
    await act(async () => {
      uploading.resolve(source());
      await loading;
    });
    expect(view.result.current.preview?.source).toEqual(source());
    expect(attached).toHaveBeenCalledTimes(1);
    expect(media.restore).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
    view.unmount();
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:chosen");
  });

  it("never attaches an old upload to a newly selected scene", async () => {
    const uploading = deferred<SceneImageReference>();
    media.upload.mockReturnValueOnce(uploading.promise);
    const attach = vi.fn(() => true);
    const view = renderHook(
      ({ current }) => useSceneImage({ scene: current, attach }),
      {
        initialProps: { current: scene("old") },
      },
    );
    let loading!: Promise<void>;
    act(() => {
      loading = view.result.current.load(file());
    });
    await waitFor(() => expect(media.upload).toHaveBeenCalledTimes(1));
    const oldSignal = media.upload.mock.calls[0][2] as AbortSignal;
    view.rerender({ current: scene("new") });
    expect(oldSignal.aborted).toBe(true);
    await act(async () => {
      uploading.resolve(source());
      await loading;
    });
    expect(attach).not.toHaveBeenCalled();
    expect(view.result.current.preview).toBeNull();
    expect(view.result.current.notice).toBe("");
    expect(view.result.current.uploading).toBe(false);
    expect(revoke).toHaveBeenCalledWith("blob:chosen");
  });

  it("cancels a pending preparation when switching between scenes sharing the current saved reference", async () => {
    const shared = source(),
      prepared = deferred<SceneImagePreview>(),
      attach = vi.fn(() => true),
      pending = vi.fn();
    const view = renderHook(
      ({ current }) =>
        useSceneImage({ scene: current, attach, onPending: pending }),
      { initialProps: { current: scene("scene-A", shared) } },
    );
    await waitFor(() =>
      expect(view.result.current.preview?.source).toEqual(shared),
    );
    media.prepare.mockReturnValueOnce(prepared.promise);
    let loading!: Promise<void>;
    act(() => {
      loading = view.result.current.load(file());
    });
    expect(view.result.current.uploading).toBe(true);
    expect(pending).toHaveBeenLastCalledWith(true);
    view.rerender({ current: scene("scene-C", shared) });
    expect(view.result.current.uploading).toBe(false);
    expect(view.result.current.failedFile).toBeNull();
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(view.result.current.preview?.url).toBe(`blob:${shared.media_id}`);
    await act(async () => {
      prepared.resolve(preview("blob:late-scene-A-selection"));
      await loading;
    });
    expect(view.result.current.preview?.source).toEqual(shared);
    expect(view.result.current.preview?.url).toBe(`blob:${shared.media_id}`);
    expect(media.restore).toHaveBeenCalledTimes(1);
    expect(media.upload).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      "blob:late-scene-A-selection",
    );
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(view.result.current.unassigned).toBe(false);
    expect(view.result.current.notice).not.toContain("原图已关联到草稿");
  });

  it("releases late preparation on unmount instead of uploading or attaching it", async () => {
    const preparing = deferred<SceneImagePreview>();
    media.prepare.mockReturnValueOnce(preparing.promise);
    const attach = vi.fn(() => true),
      pending = vi.fn();
    const view = renderHook(() =>
      useSceneImage({ scene: scene(), attach, onPending: pending }),
    );
    let loading!: Promise<void>;
    act(() => {
      loading = view.result.current.load(file());
    });
    view.unmount();
    await act(async () => {
      preparing.resolve(preview("blob:late"));
      await loading;
    });
    expect(media.upload).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(pending).toHaveBeenLastCalledWith(false);
    expect(revoke).toHaveBeenCalledWith("blob:late");
  });
});
