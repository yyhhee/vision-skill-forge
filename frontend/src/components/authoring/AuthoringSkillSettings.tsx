import { useState, type ReactNode } from "react";
import {
  ArrowsClockwiseIcon,
  DownloadSimpleIcon,
  UploadSimpleIcon,
} from "@phosphor-icons/react";
import type { AuthoringDraft, SavedAuthoring } from "../../data/authoringApi";
import { SavedSkillCopyDialog } from "./SavedSkillCopyDialog";
import { Button, Modal } from "../ui";
import "./authoring-skill-settings.css";

export function AuthoringSkillSettings({
  document,
  edit,
  busy,
  onClose,
  onSave,
  onExport,
  onImport,
  onReload,
  reviewContent,
  originContent,
  children,
  saved,
  canCopy,
  onCopied,
}: {
  document: AuthoringDraft;
  edit: (change: (draft: AuthoringDraft) => void) => void;
  busy: boolean;
  onClose: () => void;
  onSave: () => void;
  onExport: () => void;
  onImport: (file: File) => void;
  onReload: () => void;
  reviewContent?: ReactNode;
  originContent?: ReactNode;
  children?: ReactNode;
  saved?: SavedAuthoring | null;
  canCopy?: boolean;
  onCopied?: (saved: SavedAuthoring) => void;
}) {
  const [copyOpen, setCopyOpen] = useState(false);
  return (
    <>
      <Modal
        title="技能设置"
        onClose={onClose}
        footer={
          <>
            <Button aria-label="关闭技能设置" onClick={onClose}>
              关闭
            </Button>
            <Button
              variant="primary"
              disabled={busy || !document.display_name.trim()}
              onClick={onSave}
            >
              保存修改
            </Button>
          </>
        }
      >
        <section className="authoring-skill-settings" aria-label="编辑技能设置">
          <p className="authoring-skill-settings-intro">
            修改先保留在草稿，保存后用于检查和检测。
          </p>
          <fieldset disabled={busy} className="authoring-skill-settings-fields">
            <label>
              技能名称
              <input
                autoFocus
                value={document.display_name}
                maxLength={120}
                onChange={(event) =>
                  edit((draft) => {
                    draft.display_name = event.target.value;
                  })
                }
              />
            </label>
            <label>
              用于图片还是视频
              <select
                aria-label="媒体能力"
                value={document.media_requirement}
                onChange={(event) =>
                  edit((draft) => {
                    draft.media_requirement = event.target
                      .value as AuthoringDraft["media_requirement"];
                  })
                }
              >
                <option value="image">图片</option>
                <option value="video">视频</option>
                <option value="both">图片和视频</option>
              </select>
              <small>只改变适用媒体，不会自动重写已有条件。</small>
            </label>
            <label>
              说明（可留空）
              <textarea
                aria-label="说明（可留空）"
                rows={3}
                maxLength={4000}
                value={document.description}
                placeholder="说明这个技能要检查什么"
                onChange={(event) =>
                  edit((draft) => {
                    draft.description = event.target.value;
                  })
                }
              />
            </label>
          </fieldset>
          {(reviewContent || children) && (
            <section className="authoring-skill-settings-review">
              {reviewContent}
              {children}
            </section>
          )}
          <details className="authoring-skill-settings-more">
            <summary>备份与更多操作</summary>
            <div className="authoring-skill-settings-tools">
              <label className="authoring-skill-settings-import">
                <UploadSimpleIcon size={17} aria-hidden="true" />
                <span>导入草稿备份</span>
                <input
                  type="file"
                  aria-label="导入草稿备份"
                  accept="application/json,.json"
                  disabled={busy}
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) onImport(file);
                  }}
                />
              </label>
              <Button
                disabled={busy}
                icon={DownloadSimpleIcon}
                onClick={onExport}
              >
                导出当前输入备份
              </Button>
              <Button
                disabled={busy}
                icon={ArrowsClockwiseIcon}
                onClick={onReload}
              >
                重新加载服务器
              </Button>
            </div>
            <p>关闭此窗口会保留当前草稿。重新加载前请先保存或导出修改。</p>
            {originContent && (
              <div className="authoring-skill-settings-origin">
                {originContent}
              </div>
            )}
          </details>
          {saved && onCopied && (
            <div className="authoring-skill-settings-reuse">
              <Button
                disabled={busy || !canCopy}
                onClick={() => setCopyOpen(true)}
              >
                另存副本
              </Button>
              <small>
                {canCopy
                  ? "复制完整配置与标注，保留原技能。"
                  : "先保存当前修改，再另存副本。"}
              </small>
            </div>
          )}
        </section>
      </Modal>
      {copyOpen && saved && onCopied && (
        <SavedSkillCopyDialog
          source={saved}
          onClose={() => setCopyOpen(false)}
          onSaved={(copy) => {
            setCopyOpen(false);
            onCopied(copy);
          }}
        />
      )}
    </>
  );
}
