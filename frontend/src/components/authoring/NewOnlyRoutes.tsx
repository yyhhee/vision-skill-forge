import { lazy, Suspense } from "react";
import { AppShell } from "../AppShell";
import { Button } from "../ui";
import { authoringPageUrl } from "../../data/newNavigation";

const Workspace = lazy(() =>
  import("./AuthoringWorkspace").then((m) => ({
    default: m.AuthoringWorkspace,
  })),
);
const Library = lazy(() =>
  import("./UnifiedSkills").then((m) => ({ default: m.UnifiedSkills })),
);
const Create = lazy(() =>
  import("./UnifiedCreate").then((m) => ({ default: m.UnifiedCreate })),
);
const Management = lazy(() =>
  import("./RuntimeManagement").then((m) => ({ default: m.RuntimeManagement })),
);

export function NewOnlyRoutes({
  navigate,
}: {
  navigate: (url: string) => void;
}) {
  const path = location.pathname;
  const editor = path.match(/^\/skills\/(skill_[0-9a-f]{32})\/editor\/?$/);
  const run = path.match(/^\/runs\/(run_[0-9a-f]{32})\/?$/);
  let content;
  if (editor)
    content = (
      <Workspace
        key={editor[1]}
        initialSkillId={editor[1]}
        navigate={navigate}
      />
    );
  else if (path === "/skills/new")
    content = (
      <Create
        key={location.search}
        exampleId={new URLSearchParams(location.search).get("example") ?? ""}
        navigate={navigate}
      />
    );
  else if (["/", "/skills", "/skills/", "/server-skills"].includes(path))
    content = <Library navigate={navigate} />;
  else if (path === "/settings/models")
    content = <Management kind="models" navigate={navigate} />;
  else if (path === "/settings/capabilities")
    content = <Management kind="capabilities" navigate={navigate} />;
  else if (["/runs", "/runs/"].includes(path) || run)
    content = <Management kind="runs" runId={run?.[1]} navigate={navigate} />;
  else
    content = (
      <AppShell
        className="authoring-shell"
        dirty={false}
        revision={0}
        showRevision={false}
        title="页面不可用"
        onApply={() => {}}
        onRun={() => {}}
        onMenu={() => {}}
        onNavigate={(label) => navigate(authoringPageUrl(label))}
        actions={
          <Button onClick={() => navigate("/skills")}>返回技能库</Button>
        }
        footerLabel="视觉技能开发与真实验证"
      >
        <main className="authoring-workspace authoring-home">
          <h1>这个链接暂不能打开</h1>
          <p role="alert">
            此地址没有对应的技能或已接入页面。请从技能库打开已保存技能，或新建技能；不会替换为其它配置或模拟结果。
          </p>
          <Button onClick={() => navigate("/skills/new")}>新建技能</Button>
        </main>
      </AppShell>
    );
  return (
    <Suspense
      fallback={
        <main className="run-page" role="status">
          正在加载工作台…
        </main>
      }
    >
      {content}
    </Suspense>
  );
}
