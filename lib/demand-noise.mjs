/**
 * VTY-30 需求雷达噪音规则（共享模块，唯一实现）。
 *
 * isNoisyDemand(item) 对每条 demandSignals 判断是否为「课程练习 / 空壳模板 / 机器人报告」噪音，
 * 命中任一规则即返回 true（应排除）。渲染层（app/report/[date]/page.tsx）与生成层
 * （scripts/generate-daily-tech.mjs）都 import 同一个函数，不写两份。
 *
 * 五条规则（命中数按 134 期归档独立现算，见 PRD v1.2 §6.3）：
 *   E1 标题 /^\s*exercise\s*:/i                    GitHub Skills 练习（49）
 *   E2 source+link+title /skills-[a-z0-9-]+/i       仓库名特征（47，含于 E1）
 *   E3 标题+摘要含 Welcome to your Skills exercise   正文模板（49）
 *   N1 标题 trim 后恰为 feature request（忽略大小写） 空壳模板词（8）
 *   N2 机器人/CI 报告特征                            非需求（6）
 * E1∪E2∪E3 = 49，N1∪N2 = 14，两组无交集，合计 63；581 → 518。
 *
 * 这是照归档样本拟合的规则，只声明这 63 条不上站，不是通用质量模型。
 */

const RE_EXERCISE_TITLE = /^\s*exercise\s*:/i;
const RE_SKILLS_REPO = /skills-[a-z0-9-]+/i;
const TEMPLATE_PHRASE = "welcome to your skills exercise";
const RE_FEATURE_REQUEST = /^feature request$/i;
const RE_BOT_REPORT =
  /\[(CI Monitor|TEST\/SANDBOX|SWARM TASK)\]|Daily Report|Day \d+ report|Watcher is alive|^chore\(|^\[upstream\]/i;

/** 返回命中的规则编号数组（E1/E2/E3/N1/N2），未命中返回空数组。供日志归因使用。 */
export function noisyDemandRules(item) {
  if (!item || typeof item !== "object") return [];

  const title = typeof item.title === "string" ? item.title : "";
  const summary = typeof item.summary === "string" ? item.summary : "";
  const source = typeof item.source === "string" ? item.source : "";
  const link = typeof item.link === "string" ? item.link : "";
  const matched = [];

  if (RE_EXERCISE_TITLE.test(title)) matched.push("exercise");
  if (RE_SKILLS_REPO.test(`${source} ${link} ${title}`)) matched.push("skills");
  if (`${title} ${summary}`.toLowerCase().includes(TEMPLATE_PHRASE)) matched.push("template");
  if (RE_FEATURE_REQUEST.test(title.trim())) matched.push("featureRequest");
  if (RE_BOT_REPORT.test(title)) matched.push("bot");

  return matched;
}

/**
 * 是否为噪音需求，应排除。
 * @param {unknown} item
 * @returns {boolean}
 */
export function isNoisyDemand(item) {
  return noisyDemandRules(item).length > 0;
}

/**
 * 按规则归因汇总（构建日志用）：exercise = E1/E2/E3 命中数，template = 仅 N1，bot = 仅 N2。
 * 口径与 PRD 的 reasons={exercise:49, template:8, bot:6} 对齐：
 *   exercise 组 = 命中 E1/E2/E3 任一条（49，含 skills/template phrase 的并集）
 *   template 组 = N1 空壳模板词（8）
 *   bot 组 = N2 机器人/CI 报告（6）
 */
export function summarizeNoise(items) {
  let exercise = 0;
  let template = 0;
  let bot = 0;
  for (const item of items) {
    const rules = noisyDemandRules(item);
    if (!rules.length) continue;
    if (rules.some((r) => r === "exercise" || r === "skills" || r === "template")) exercise += 1;
    else if (rules.includes("featureRequest")) template += 1;
    else if (rules.includes("bot")) bot += 1;
  }
  return { exercise, template, bot };
}
