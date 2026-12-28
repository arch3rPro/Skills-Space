import { FieldDescription } from "./ui/field";

export function SkillExclusionHelp({ zh }: { zh: boolean }) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const rules = [
    ["doc-tools", t("匹配完整名称，例如 Doc-Tools", "Match the full name, such as Doc-Tools")],
    ["demo-*", t("以 demo- 开头，* 匹配零个或多个字符", "Starts with demo-. * matches zero or more characters")],
    ["*-test", t("以 -test 结尾，例如 api-test", "Ends with -test, such as api-test")],
    ["tool-?", t("? 匹配一个字符，匹配 tool-1，不匹配 tool-12", "? matches one character, so tool-1 matches and tool-12 does not")],
  ];
  return (
    <div className="flex flex-col gap-2">
      <FieldDescription>{t(
        "按技能名筛选，忽略大小写。每行一条，命中任意一条就从本次安装列表移除。已安装的技能不受影响。",
        "Match skill names without regard to case. Use one rule per line. Any match hides the skill from installation without affecting installed skills.",
      )}</FieldDescription>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rules.map(([pattern, meaning]) => (
          <div key={pattern} className="contents">
            <dt><code>{pattern}</code></dt>
            <dd className="text-muted-foreground">{meaning}</dd>
          </div>
        ))}
      </dl>
      <FieldDescription>{t(
        "不要用逗号分隔多条规则。单独一行 * 会排除所有技能。",
        "Use separate lines, not commas. A line containing only * excludes all skills.",
      )}</FieldDescription>
    </div>
  );
}
