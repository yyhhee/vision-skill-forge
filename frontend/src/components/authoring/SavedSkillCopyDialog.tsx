import { useRef, useState } from "react";
import { authoringApi, type SavedAuthoring } from "../../data/authoringApi";
import { Button, Modal } from "../ui";

export function SavedSkillCopyDialog({
  source,
  onClose,
  onSaved,
}: {
  source: SavedAuthoring;
  onClose: () => void;
  onSaved: (saved: SavedAuthoring) => void;
}) {
  const [name, setName] = useState(
    `${source.document.display_name} 副本`.slice(0, 120),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const active = useRef(false),
    requestId = useRef(crypto.randomUUID().replaceAll("-", ""));
  const copy = async () => {
    if (active.current || !name.trim()) return;
    active.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await authoringApi.copy(
        source,
        requestId.current,
        name.trim(),
      );
      onSaved(saved);
    } catch (failure) {
      setError(
        (failure as Error).message ||
          "未确认副本保存成功，请重试；原技能保留。表单重试不会重复创建同一副本。",
      );
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return (
    <Modal
      title="另存技能副本"
      onClose={() => {
        if (!busy) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={busy || !name.trim()}
            onClick={() => void copy()}
          >
            {busy ? "正在保存…" : "保存副本"}
          </Button>
        </>
      }
    >
      <p>
        完整复制“{source.document.display_name}”的已保存配置和标注，原技能保留。
      </p>
      <label className="authoring-copy-name">
        副本名称
        <input
          autoFocus
          maxLength={120}
          disabled={busy}
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            requestId.current = crypto.randomUUID().replaceAll("-", "");
            setError("");
          }}
        />
      </label>
      <p>副本可以独立修改；运行记录仍在原技能中，副本需重新验证。</p>
      {error && <p role="alert">{error}</p>}
    </Modal>
  );
}
