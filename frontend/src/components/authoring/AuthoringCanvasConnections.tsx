import { useEffect, useState } from "react";
import type {
  AuthoringCapability,
  AuthoringDraft,
} from "../../data/authoringApi";
import {
  connectionCandidates,
  connectionSources,
  connectionTargets,
  connectAuthoring,
  disconnectAuthoring,
} from "../../data/authoringConnections";
import { Button } from "../ui";

/** Keyboard equivalent of wiring ports, using exactly the same mutation and validation. */
export function AuthoringCanvasConnections({
  document,
  catalog,
  targetId,
  onTarget,
  apply,
  onClose,
}: {
  document: AuthoringDraft;
  catalog: AuthoringCapability[];
  targetId: string;
  onTarget: (id: string) => void;
  apply: (make: () => AuthoringDraft, message: string) => void;
  onClose: () => void;
}) {
  const targets = connectionTargets(document, catalog);
  const target = targets.find((port) => port.id === targetId);
  const sources = connectionSources(document, catalog);
  const candidates = target
    ? connectionCandidates(document, catalog, target.id)
    : [];
  const [source, setSource] = useState("");
  useEffect(() => setSource(""), [targetId]);
  const sourceName = (ref: string) =>
    sources.find((entry) => entry.ref === ref)?.name ?? "已失效的来源";
  return (
    <section className="aw-connection-editor" aria-label="连接节点">
      <header>
        <strong>连接节点</strong>
        <Button onClick={onClose}>关闭连接设置</Button>
      </header>
      <p>
        将一个节点的结果作为另一个节点的输入。只列出类型兼容且不会形成循环的来源；图片输入由运行时提供。
      </p>
      <div className="aw-connection-fields">
        <label>
          连接到哪个输入
          <select
            value={target?.id ?? ""}
            onChange={(e) => onTarget(e.target.value)}
          >
            <option value="">请选择输入端口</option>
            {targets.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          使用哪个来源
          <select
            value={
              candidates.some((entry) => entry.ref === source) ? source : ""
            }
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="">请选择上游结果</option>
            {candidates.map((entry) => (
              <option key={entry.ref} value={entry.ref}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>
        <Button
          variant="primary"
          disabled={
            !target ||
            !source ||
            !candidates.some((entry) => entry.ref === source)
          }
          onClick={() =>
            apply(
              () => connectAuthoring(document, catalog, target!.id, source),
              "连接已更新，尚未保存。",
            )
          }
        >
          建立连接
        </Button>
      </div>
      {target && (
        <>
          <p>
            {target.multiple
              ? "此输入可连接多个来源。组合方式在对应节点中设置。"
              : "此输入只接收一个来源；新连接会替换原来源。"}
          </p>
          {!target.currentSources.length ? (
            <p className="aw-unconfigured">
              尚未连接{target.required ? "，补齐后才可通过检查。" : "。"}
            </p>
          ) : (
            <ul>
              {target.currentSources.map((ref) => (
                <li key={ref}>
                  <span>{sourceName(ref)}</span>
                  <Button
                    aria-label={`断开${sourceName(ref)}到${target.name}`}
                    onClick={() =>
                      apply(
                        () =>
                          disconnectAuthoring(
                            document,
                            catalog,
                            target.id,
                            ref,
                          ),
                        "已断开连接；草稿可保存，缺少必要来源时不能运行。",
                      )
                    }
                  >
                    断开连接
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {!candidates.length && (
            <p>
              没有可连接的来源。请先添加能够提供所需结果的条件，或检查该输出的结果类型。
            </p>
          )}
        </>
      )}
      {!targets.length && (
        <p>
          还没有接收结果的节点。可先添加计数、属性条件或业务输出；检测目标直接读取输入画面。
        </p>
      )}
    </section>
  );
}
