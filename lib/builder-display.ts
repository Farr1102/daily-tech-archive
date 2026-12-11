/**
 * VTY-53：AI Builders 条目的展示派生（唯一实现）。
 *
 * 归档里 builderSignals 的 title 不是标题，而是正文前 90 字的硬截断；summary 是同一段
 * 正文前 150 字的截断。页面把两者直接渲染，等于同一段话显示两遍（610/610 条命中）。
 *
 * 本模块从归档 summary 派生「首句标题 + 剩余正文」，报告页与检索索引共用，只读归档
 * 字段，不联网、不写文件、不改 schema。规则逐字对应 PRD v1.2 §5.1，改动规则前先改 PRD。
 *
 * 三个展示分支钉在归档字段上（先看归档 summary/title 的 trim 结果，再看派生结果）：
 *   A. summary 与 title trim 后都空 → emptySource 为真且 title 为空 → 不渲染整卡、不进索引；
 *   B. summary trim 后空、title 非空 → emptySource 为真但 title 有值 → 标题用归档 title，
 *      摘要行渲染「暂无简介」（VTY-47 AC-03 口径）；
 *   C. summary trim 后非空 → 渲染派生 title；派生 body 为空时不渲染摘要行 <p>。
 *
 * 派生类断言只覆盖 C 支：A、B 两支没有 base 可派生。
 */

export type BuilderDisplaySource = {
  title?: string | null;
  summary?: string | null;
};

export type BuilderDisplay = {
  /** 标题行文本：titleRaw 加上截断标记 …（未截断时无 …）。 */
  title: string;
  /** 剩余正文；为空串表示全文都在标题里（C 支不渲染摘要行）。 */
  body: string;
  /** 标题正文（不含 …）。 */
  titleRaw: string;
  /** 截断点（base 的字符下标）。 */
  cut: number;
  /** 是否按词边界截断（标题带 …）。 */
  ellipsis: boolean;
  /** 截断点处是否跳过一个空格（该空格不回填到渲染文本，见 PRD §5.1 硬约束）。 */
  skippedSpace: boolean;
  /** 派生所用的 base（summary.trim()，空则 title.trim()，去掉末尾一个 ... 后再 trim）。 */
  base: string;
  /** 归档 summary 与 title trim 后都为空（A 支）。 */
  emptySource: boolean;
};

const PUNCT = new Set([".", "!", "?", "。", "！", "？"]);

/** 标题正文的长度上限：正文给到 80 字，… 只是标记，不挤占正文额度（PRD §5.1 长度口径）。 */
const TITLE_MAX = 80;

const isUrlToken = (token: string): boolean => /:\/\//.test(token) || /^https?$/i.test(token);

/** 以空白切分 base，返回含 :// 的片段所占的字符区间 [start, end)。 */
function urlRanges(base: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  while (i < base.length) {
    if (/\s/.test(base[i])) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < base.length && !/\s/.test(base[j])) j += 1;
    if (isUrlToken(base.slice(i, j))) out.push([i, j]);
    i = j;
  }
  return out;
}

const inRanges = (ranges: Array<[number, number]>, pos: number): boolean =>
  ranges.some(([start, end]) => pos >= start && pos < end);

/** 按词边界截断：取 max 之前最后一个空格；找不到空格（或空格在下标 0）则取 max。 */
function truncAtSpace(base: string, max: number): number {
  if (base.length <= max) return base.length;
  const space = base.lastIndexOf(" ", max);
  return space > 0 ? space : max;
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** 派生「首句标题 + 剩余正文」。纯函数，规则见 PRD v1.2 §5.1。 */
export function deriveBuilderDisplay(item: BuilderDisplaySource | null | undefined): BuilderDisplay {
  const summary = textOf(item?.summary);
  const title = textOf(item?.title);

  // 第 1～2 步：base 取 summary，空则回退 title；去掉末尾一个 ... 再 trim。
  let base = summary.trim() || title.trim();
  base = base.replace(/\.\.\.$/, "").trim();

  // 第 3 步：两处都空（A 支）。
  if (!base) {
    return {
      title: "",
      body: "",
      titleRaw: "",
      cut: 0,
      ellipsis: false,
      skippedSpace: false,
      base,
      emptySource: true,
    };
  }

  // 第 4～5 步：找第一个句末标点，排除 URL 片段内的点，以及夹在两个数字之间的小数点。
  const ranges = urlRanges(base);
  let cut = -1;
  for (let i = 0; i < base.length; i += 1) {
    const char = base[i];
    if (!PUNCT.has(char)) continue;
    if (inRanges(ranges, i)) continue;
    if (char === "." && /\d/.test(base[i - 1] || "") && /\d/.test(base[i + 1] || "")) continue;
    cut = i + 1;
    break;
  }

  // 第 6 步：超过 80 字则回退到词边界并加 …；没有句末标点时按长度决定是否截断。
  let ellipsis = false;
  if (cut > 0) {
    if (cut > TITLE_MAX) {
      cut = truncAtSpace(base, TITLE_MAX);
      ellipsis = true;
    }
  } else if (base.length > TITLE_MAX) {
    cut = truncAtSpace(base, TITLE_MAX);
    ellipsis = true;
  } else {
    cut = base.length;
  }

  // 第 7～9 步：titleRaw + 剩余正文；截断点处只跳过一个空格，其余一律不动。
  const titleRaw = base.slice(0, cut);
  let rest = base.slice(cut);
  let skippedSpace = false;
  if (rest.startsWith(" ")) {
    rest = rest.slice(1);
    skippedSpace = true;
  }

  return {
    title: titleRaw + (ellipsis ? "…" : ""),
    body: rest,
    titleRaw,
    cut,
    ellipsis,
    skippedSpace,
    base,
    emptySource: false,
  };
}

/** A 支判据：归档 summary 与 title trim 后都为空。这类条目既不渲染也不进索引。 */
export function isBuilderEmptySource(item: BuilderDisplaySource | null | undefined): boolean {
  const display = deriveBuilderDisplay(item);
  return display.emptySource && display.title === "";
}
