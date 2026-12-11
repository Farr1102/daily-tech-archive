import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isNoisyDemand, noisyDemandRules, summarizeNoise } from '../lib/demand-noise.mjs';

const TIMEZONE = 'Asia/Shanghai';
const TIMEZONE_LABEL = '北京时间 UTC+8';
const OUTPUT_DIR = process.env.DAILY_TECH_OUTPUT_DIR || 'daily-tech';
const FEISHU_WEBHOOK_URL = process.env.FEISHU_WEBHOOK_URL || '';
const SEND_FEISHU = String(process.env.SEND_FEISHU || 'true').toLowerCase() !== 'false';
const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';

const MAX_NEWS = numberEnv('MAX_NEWS', 10);
const MAX_GITHUB = numberEnv('MAX_GITHUB', 5);
const MAX_BUILDERS = numberEnv('MAX_BUILDERS', 5);
const MAX_DEMANDS = numberEnv('MAX_DEMANDS', 5);

const warnings = [];
const selectionStats = {
  availableSources: 0,
  relaxedPerSourceCap: false,
  summaryCandidateCount: 0,
};
const SUMMARY_MIN_DEFAULT = 20;

// 过滤与实体规则从 config/news-filters.json 读取；默认值为空，配置缺失时不会静默套用旧规则。
const FILTERS_CONFIG_PATH = process.env.NEWS_FILTERS_CONFIG || path.join(process.cwd(), 'config', 'news-filters.json');
const DEFAULT_FILTERS = {
  promoTitlePatterns: [],
  promoSummaryPatterns: [],
  promoUrlPatterns: [],
  boilerplatePatterns: [],
  cnEntities: [],
  enEntities: [],
};
const filterStats = {
  promo: { count: 0, bySource: {}, items: [] },
  boilerplate: { count: 0, bySource: {}, items: [] },
};

function numberEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

// VTY-44：SUMMARY_MIN 必须让 0 生效，不能复用 numberEnv（它对 <= 0 回退默认值）。
function summaryMinFromEnv(env = process.env) {
  const raw = env.SUMMARY_MIN;
  const value = raw === undefined || raw === '' ? SUMMARY_MIN_DEFAULT : Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`SUMMARY_MIN 非法: ${raw}`);
  return value;
}

function shanghaiDateParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date).reduce((acc, part) => {
    if (part.type !== 'literal') acc[part.type] = part.value;
    return acc;
  }, {});

  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function shanghaiDateKey(date = new Date()) {
  const parts = shanghaiDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shanghaiDateTime(date = new Date()) {
  const parts = shanghaiDateParts(date);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function dateKeyFrom(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return shanghaiDateKey(date);
}

function decodeHtml(input = '') {
  const named = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '-',
    mdash: '-',
  };

  return String(input)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (_, n) => named[n.toLowerCase()] || `&${n};`);
}

function clean(input = '') {
  return decodeHtml(input)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncate(input = '', length = 140) {
  const value = clean(input);
  if (value.length <= length) return value;
  return `${value.slice(0, length - 1).trim()}...`;
}

function markdownLink(text, href) {
  const label = clean(text).replace(/\]/g, '\\]');
  return href ? `[${label}](${href})` : label;
}

function escapeLarkMd(input = '') {
  return clean(input)
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/`/g, "'");
}

function larkLink(text, href) {
  const label = escapeLarkMd(truncate(text, 64)) || '打开链接';
  return href ? `[${label}](${href})` : label;
}

function hasChinese(input = '') {
  return /[\u4e00-\u9fff]/.test(String(input));
}

function compilePatterns(patterns = [], flags = 'i', label = 'filters') {
  return patterns
    .map((pattern) => {
      try {
        return { pattern, regex: new RegExp(pattern, flags) };
      } catch (error) {
        warnings.push(`${label} -> invalid pattern ${pattern}: ${error.message}`);
        return null;
      }
    })
    .filter(Boolean);
}

async function loadFilters() {
  let config = {};
  try {
    config = JSON.parse(await fs.readFile(FILTERS_CONFIG_PATH, 'utf8'));
  } catch (error) {
    warnings.push(`filters config -> ${error.message || String(error)}`);
  }
  const merged = { ...DEFAULT_FILTERS, ...config };
  return {
    promoTitle: compilePatterns(merged.promoTitlePatterns, 'i', 'filters.promoTitlePatterns'),
    promoSummary: compilePatterns(merged.promoSummaryPatterns, 'i', 'filters.promoSummaryPatterns'),
    promoUrl: compilePatterns(merged.promoUrlPatterns, 'i', 'filters.promoUrlPatterns'),
    boilerplate: compilePatterns(merged.boilerplatePatterns, 'gi', 'filters.boilerplatePatterns'),
    cnEntities: merged.cnEntities || [],
    enEntities: merged.enEntities || [],
    productFamilies: merged.productFamilies || [],
    productQualifiers: merged.productQualifiers || [],
    productPlatforms: merged.productPlatforms || [],
    // VTY-12：数量容差档、型号后缀闭集、交付判断规则，都放在同一份配置里。
    quantityTolerance: merged.quantityTolerance || null,
    modelSuffixes: merged.modelSuffixes || null,
    deliveryRules: merged.deliveryRules || null,
  };
}

// 模块加载时读一次配置：QA 的隔离复跑脚本只把实体与产品清单传进 eventMatch，
// 数量容差与型号后缀表若只能从 options 传入，隔离复跑就拿不到新规则。
// 读取配置放在这里（而不是写死在函数里）也让 NEWS_FILTERS_CONFIG 的四份变体
// 只需改环境变量并启动新进程即可生效（VTY-12 AC-05）。
const activeFilters = await loadFilters();

function matchRule(text, rules = []) {
  const value = String(text || '');
  if (!value) return '';
  for (const rule of rules) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(value)) return rule.pattern;
  }
  return '';
}

function recordPromoFiltered(item, reason) {
  filterStats.promo.count += 1;
  const source = item.source || '未知来源';
  filterStats.promo.bySource[source] = (filterStats.promo.bySource[source] || 0) + 1;
  if (filterStats.promo.items.length < 50) {
    filterStats.promo.items.push({ source, title: item.title, link: item.link, reason });
  }
}

function recordBoilerplateClean(source, title, removed) {
  filterStats.boilerplate.count += 1;
  filterStats.boilerplate.bySource[source] = (filterStats.boilerplate.bySource[source] || 0) + 1;
  if (filterStats.boilerplate.items.length < 50) {
    filterStats.boilerplate.items.push({ source, title, removed });
  }
}

function resetFilterStats() {
  filterStats.promo = { count: 0, bySource: {}, items: [] };
  filterStats.boilerplate = { count: 0, bySource: {}, items: [] };
}

// 站点样板与关注引导：只删模板，不动正文。返回清洗后的摘要与被删除的规则，便于归档统计。
function cleanSummary(input = '', filters = {}) {
  let value = clean(input);
  const removed = [];
  for (const rule of filters.boilerplate || []) {
    const matches = value.match(rule.regex);
    if (!matches) continue;
    value = value.replace(rule.regex, ' ');
    removed.push(rule.pattern);
  }
  value = value
    .replace(/\[?\s*(?:…+|\.{3,})\s*\]?/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s>·•\-–—|:：,，.。;；]+/u, '')
    .replace(/[\s>·•\-–—|:：,，;；]+$/u, '')
    .trim();
  if (value.length < 4 || !/[\p{L}\p{N}]/u.test(value)) return { value: '', removed };
  return { value, removed };
}

// 优惠码 / 返利 / 促销类条目：标题、链接或强推广摘要命中即整条丢弃。
function isPromotionalItem(item, filters = {}) {
  const titleHit = matchRule(item.title, filters.promoTitle);
  if (titleHit) return { promo: true, reason: `title matched ${titleHit}` };
  const urlHit = matchRule(item.link, filters.promoUrl);
  if (urlHit) return { promo: true, reason: `link matched ${urlHit}` };
  const summaryHit = matchRule(item.summary, filters.promoSummary);
  if (summaryHit) return { promo: true, reason: `summary matched ${summaryHit}` };
  return { promo: false, reason: '' };
}

function uniqueBy(items, keyFn) {
  const seen = new Set();
  const result = [];
  for (const item of items) {
    const key = String(keyFn(item) || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function describeNetworkError(error) {
  const code = error?.cause?.code || error?.code;
  if (code) return `network error ${code}`;
  const cause = error?.cause?.message || error?.message || String(error);
  return `network error ${cause}`;
}

async function requestText(url, options = {}) {
  const timeout = options.timeout || 30000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'daily-tech-archive-github-action/1.0',
        Accept: options.accept || '*/*',
        ...(options.headers || {}),
      },
    });
    const text = await response.text();
    if (!response.ok) {
      const snippet = truncate(text, 120);
      const error = new Error(`HTTP ${response.status} ${response.statusText}${snippet ? `: ${snippet}` : ''}`);
      error.status = response.status;
      throw error;
    }
    return {
      text,
      status: response.status,
      contentType: response.headers.get('content-type') || '',
    };
  } catch (error) {
    if (error.name === 'AbortError') {
      throw new Error(`timeout after ${timeout}ms`);
    }
    if (error.status) throw error;
    throw new Error(describeNetworkError(error));
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url, options = {}) {
  const { text } = await requestText(url, options);
  return text;
}

async function fetchJson(url, options = {}) {
  const { text } = await requestText(url, {
    ...options,
    accept: options.accept || 'application/json',
  });
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`invalid JSON: ${error.message}`);
  }
}

async function source(label, task, fallback = []) {
  try {
    return await task();
  } catch (error) {
    warnings.push(`${label} -> ${error.message || String(error)}`);
    return fallback;
  }
}

function extractTag(block, tag) {
  const pattern = new RegExp(`<(?:[\\w-]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`, 'i');
  const match = block.match(pattern);
  return match ? clean(match[1]) : '';
}

function extractLink(block) {
  const direct = extractTag(block, 'link');
  if (direct) return direct;
  const href = block.match(/<link[^>]+href=["']([^"']+)["']/i);
  return href ? decodeHtml(href[1]).trim() : '';
}

function parseFeed(xml, sourceName, filters = {}) {
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  return blocks
    .map((block) => {
      const publishedRaw =
        extractTag(block, 'pubDate') ||
        extractTag(block, 'published') ||
        extractTag(block, 'updated') ||
        extractTag(block, 'dc:date');

      const title = extractTag(block, 'title');
      const rawSummary = extractTag(block, 'description') || extractTag(block, 'summary') || extractTag(block, 'content');
      const summaryResult = cleanSummary(rawSummary, filters);
      if (summaryResult.removed.length > 0) {
        recordBoilerplateClean(sourceName, title, summaryResult.removed);
      }

      return {
        title,
        link: extractLink(block),
        summary: truncate(summaryResult.value, 180),
        publishedRaw,
        ts: Date.parse(publishedRaw) || 0,
        date: dateKeyFrom(publishedRaw),
        source: sourceName,
      };
    })
    .filter((item) => item.title && item.link);
}

async function loadNewsConfig() {
  const configPath = process.env.NEWS_SOURCES_CONFIG || path.join(process.cwd(), 'config', 'news-sources.json');
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const config = JSON.parse(raw);
    if (!Array.isArray(config.sources) || config.sources.length === 0) {
      throw new Error('sources is empty');
    }
    return config;
  } catch (error) {
    warnings.push(`news config -> ${error.message || String(error)}`);
    return { sources: [] };
  }
}

function normalizeTitle(input = '') {
  return String(input)
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\p{P}\p{S}\s]+/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function bigrams(value) {
  const grams = new Set();
  if (value.length < 2) {
    if (value) grams.add(value);
    return grams;
  }
  for (let i = 0; i < value.length - 1; i += 1) grams.add(value.slice(i, i + 2));
  return grams;
}

function titleSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (ga.size === 0 || gb.size === 0) return 0;
  let overlap = 0;
  for (const gram of ga) if (gb.has(gram)) overlap += 1;
  return (2 * overlap) / (ga.size + gb.size);
}

// 标题里的泛词：报告动词、连接词、通用词，不参与事件匹配。
const TITLE_STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'for', 'with', 'of', 'to', 'in', 'on', 'at', 'by', 'from', 'as', 'is', 'are',
  'was', 'were', 'be', 'been', 'new', 'now', 'how', 'why', 'what', 'when', 'who', 'which', 'this', 'that',
  'these', 'those', 'its', 'it', 'his', 'her', 'their', 'our', 'your', 'you', 'we', 'they', 'he', 'she',
  'but', 'not', 'than', 'then', 'so', 'if', 'into', 'over', 'after', 'before', 'about', 'more', 'most',
  'can', 'will', 'would', 'could', 'should', 'may', 'might', 'has', 'have', 'had', 'do', 'does', 'did',
  'say', 'says', 'said', 'get', 'gets', 'getting', 'got', 'come', 'comes', 'bring', 'brings', 'add', 'adds',
  'make', 'makes', 'use', 'uses', 'offer', 'offers', 'here', 'while', 'via', 'vs', 'versus', 'just', 'also',
  'first', 'best', 'top', 'launch', 'launches', 'launched', 'announce', 'announces', 'announced', 'unveil',
  'unveils', 'unveiled', 'release', 'releases', 'released', 'introduce', 'introduces', 'introduced', 'reveal',
  'reveals', 'revealed', 'debut', 'debuts', 'ai', 'own', 'director', 'commentary', 'author',
  'pro', 'max', 'plus', 'mini', 'air', 'ultra', 'lite', 'se', 'edition',
  'quarter', 'quarterly', 'annual', 'yearly', 'monthly', 'q1', 'q2', 'q3', 'q4', 'year', 'month',
]);

const TITLE_GENERIC_PHRASES = /第三季度|第四季度|第一季度|第二季度|季度|第三|第四|第一|第二|财年|半年|全年|年度|月度|同比|环比|派早报|早报|晚报|快讯|简报|日报|周报|新一代|正式|全新|新款|发布|推出|宣布|带来|亮相|上市|开售|今日|昨日|消息|报道|据悉|目前|已经|可以|如何|为什么|什么|我们|他们|以及|进行|一个|这款|那款|首次|开始|即将|计划|表示|认为|回应|官宣|最新|重磅|突发|快讯|昨日/g;

const CJK_STOP_GRAMS = new Set([
  '消息', '报道', '今日', '昨日', '今天', '昨天', '本周', '上周', '公司', '用户', '一个', '进行',
  '支持', '以及', '已经', '首次', '首款', '计划', '市场', '产品', '技术', '数据', '服务', '平台',
  '系统', '版本', '功能', '问题', '影响', '报告', '增长', '下降', '全球', '科技', '智能', '亮相',
  '公布', '曝光', '官宣', '发售', '上市', '开启', '带来', '成为', '可以', '如何', '什么', '为什么',
  '这个', '那个', '没有', '不是', '就是', '还是', '可能', '预计', '目前', '今年', '去年', '明年',
  '美国', '中国', '旗下', '联合', '首作', '实测', '杀入', '新顶', '顶流', '再度', '一镜', '到底',
  '秒一', '镜到', '底杀',
  '第三', '三季', '季度', '第四', '四季', '财年', '半年', '全年', '年度', '月度', '同比', '环比', '月份',
  '派早', '早报', '晚报', '快讯', '简报', '日报', '周报',
]);

function timeNumberSet(text = '') {
  const value = String(text);
  const numbers = new Set();
  for (const match of value.matchAll(/(\d{1,4})\s*(?:月|日|年|季度|季|q[1-4])/gi)) numbers.add(match[1]);
  for (const match of value.matchAll(/(?:q|第)\s*(\d{1,2})/gi)) numbers.add(match[1]);
  return numbers;
}

function normalizeNumberToken(token) {
  if (/^\d+(?:\.\d+)+$/.test(token)) {
    const parts = token.split('.');
    while (parts.length > 1 && parts[parts.length - 1] === '0') parts.pop();
    return parts.join('.');
  }
  return token;
}

function isYearToken(token) {
  return /^\d{4}$/.test(token) && Number(token) >= 2000 && Number(token) <= 2099;
}

// 跨语言型号锚点（VTY-11）。
// 中英文报道里写的是同一串型号字母数字，例如「英伟达发布 RTX 5090 显卡」与
// 「NVIDIA 推出 RTX 5090 显卡」都含 rtx5090；「苹果发布 iOS 26.2 测试版」与
// 「Apple releases iOS 26.2 beta」都含 ios26.2；「华为发布 Mate 80 系列」与
// 「Huawei launches Mate 80 series」都含 mate80。
// 锚点只由字母与数字构成，与叙述语言无关，因此两端命中同一锚点即可跨语言合并。
//
// 约束：
//   1. 锚点必须同时含字母与数字，纯数字（26.2）或纯字母（RTX）都不算；
//   2. 字母部分至少 1 位、数字部分至少 1 位，数字部分允许带小数点（26.2）；
//   3. 去掉字母与数字之间的分隔符后比较，RTX 5090 / rtx-5090 / RTX5090 同为一个锚点；
//   4. 年份（2026）单独不成锚点，但 4K、8K 这类规格数字需要字母前缀才成立；
//   5. 纯中文表述（第三季度、罗曼空间望远镜）抽不出锚点，按口径不要求跨语言合并。
const MODEL_ANCHOR_PATTERN = /([a-z][a-z0-9]*)[-_. ]*(\d+(?:\.\d+)?)/g;

function modelAnchors(title = '') {
  const text = String(title).toLowerCase().normalize('NFKC');
  const anchors = new Set();
  for (const match of text.matchAll(MODEL_ANCHOR_PATTERN)) {
    const letters = match[1];
    const digits = match[2];
    // 年份单独不成锚点，避免「2026 年」这类时间锚点误合并。
    if (isYearToken(digits)) continue;
    anchors.add(`${letters}${digits}`);
  }
  return anchors;
}

// 两端命中同一型号锚点时，跨语言合并成立。
// 只认共享锚点，不认单侧锚点：一侧有 rtx5090、另一侧有 rtx5080 时不合并。
function sharedModelAnchor(anchorsA, anchorsB) {
  for (const anchor of anchorsA) {
    if (anchorsB.has(anchor)) return anchor;
  }
  return null;
}

// 把标题拆成「可比较的关键词」：英文/型号词 + 中文双字词，去掉报告动词与泛词。
function contentTokens(title = '') {
  const text = String(title).toLowerCase().normalize('NFKC');
  const tokens = new Set();
  const timeNumbers = timeNumberSet(text);
  for (const match of text.matchAll(/[a-z0-9][a-z0-9.+-]*/g)) {
    const token = normalizeNumberToken(match[0].replace(/[.+-]+$/, ''));
    if (token.length < 2 || TITLE_STOPWORDS.has(token) || isYearToken(token) || timeNumbers.has(token)) continue;
    tokens.add(token);
  }
  const hanText = text.replace(TITLE_GENERIC_PHRASES, ' ');
  for (const run of hanText.match(/[\p{Script=Han}]{2,}/gu) || []) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const gram = run.slice(i, i + 2);
      if (!CJK_STOP_GRAMS.has(gram)) tokens.add(gram);
    }
  }
  return tokens;
}

// 实体：型号/版本号、配置里的公司/产品名、数字（百分比、金额、版本）。
function entityTokens(title = '', options = {}) {
  const text = String(title).toLowerCase().normalize('NFKC');
  const entities = new Set();
  const ascii = new Set();
  const timeNumbers = timeNumberSet(text);
  const enEntitySet = new Set((options.enEntities || []).map((entity) => String(entity).toLowerCase()));
  const cnEntities = options.cnEntities || [];
  const productFamilies = new Set((options.productFamilies || []).map((family) => String(family).toLowerCase()));
  const productPlatforms = new Set((options.productPlatforms || []).map((platform) => String(platform).toLowerCase()));

  for (const match of text.matchAll(/[a-z0-9][a-z0-9.+-]*/g)) {
    const token = normalizeNumberToken(match[0].replace(/[.+-]+$/, ''));
    if (token.length < 2 || timeNumbers.has(token)) continue;
    ascii.add(token);
    if (!isYearToken(token) && (/\d/.test(token) || enEntitySet.has(token) || productFamilies.has(token) || productPlatforms.has(token))) {
      entities.add(token);
    }
  }
  for (const entity of enEntitySet) {
    if (ascii.has(entity)) entities.add(entity);
  }
  for (const family of productFamilies) {
    if (family && text.includes(family)) entities.add(family);
  }
  for (const entity of cnEntities) {
    const value = String(entity).toLowerCase();
    if (!value || !text.includes(value)) continue;
    entities.add(value);
    // 中文关键词是双字词，实体也要把双字片段纳入，避免把公司名当成主题词。
    // 只对中文实体做双字拆分，避免把 openai 拆成 op/pe/en/na/ai。
    if (/[\p{Script=Han}]/u.test(value)) {
      for (let i = 0; i < value.length - 1; i += 1) entities.add(value.slice(i, i + 2));
    }
  }
  for (const match of text.matchAll(/\d+(?:\.\d+)?%?/g)) {
    const token = normalizeNumberToken(match[0]);
    if (timeNumbers.has(token.replace('%', ''))) continue;
    if (!isYearToken(token.replace('%', ''))) entities.add(`n:${token}`);
  }
  return entities;
}

const EVENT_TOPIC_WORDS = {
  launch: ['发布', '推出', '上市', '开售', '发售', '亮相', '官宣', '上线', '开启', '预售', '首销', '首发', 'launch', 'launches', 'launched', 'unveil', 'unveils', 'unveiled', 'announce', 'announces', 'announced', 'release', 'releases', 'released', 'debut', 'debuts', 'preorder'],
  price: ['涨价', '降价', '调价', '售价', '定价', '价格', '优惠', '折扣', '促销', 'price', 'pricing', 'discount', 'coupon', 'deal'],
  delivery: ['交付', '销量', '出货', '订单', '销售', 'deliveries', 'delivery', 'sales', 'shipments', 'orders'],
  earnings: ['财报', '营收', '净利', '利润', '亏损', '盈利', '业绩', 'earnings', 'revenue', 'profit', 'loss', 'results'],
  recall: ['召回', 'recall', 'recalls'],
  security: ['漏洞', '攻击', '泄露', '勒索', '黑客', '安全', 'vulnerability', 'breach', 'attack', 'hack', 'ransomware', 'leak'],
  legal: ['诉讼', '起诉', '和解', '调查', '罚款', '裁决', 'lawsuit', 'sue', 'settlement', 'investigation', 'fine', 'ruling'],
  layoffs: ['裁员', '离职', '招聘', 'layoff', 'layoffs', 'hiring'],
  funding: ['融资', '投资', 'funding', 'raise'],
  merger: ['合并', '收购', '终止', '谈判', 'merger', 'acquisition', 'acquire', 'terminate', 'talks'],
  partnership: ['合作', '联手', 'partnership', 'partner', 'team up'],
  production: ['停产', '复产', '量产', 'halt', 'resume', 'production'],
};

const EVENT_TOPIC_MATCHERS = Object.entries(EVENT_TOPIC_WORDS).map(([topic, words]) => ({
  topic,
  matchers: words.map((word) => {
    const value = word.toLowerCase();
    return /^[a-z]+(?: [a-z]+)*$/.test(value) ? new RegExp(`\\b${value}\\b`, 'i') : value;
  }),
}));

function eventTopics(title = '') {
  const text = String(title).toLowerCase().normalize('NFKC');
  const topics = new Set();
  for (const { topic, matchers } of EVENT_TOPIC_MATCHERS) {
    if (matchers.some((matcher) => (typeof matcher === 'string' ? text.includes(matcher) : matcher.test(text)))) {
      topics.add(topic);
    }
  }
  return topics;
}

function productSignature(title = '', options = {}) {
  const text = String(title).toLowerCase().normalize('NFKC');
  const families = new Set();
  for (const family of options.productFamilies || []) {
    const value = String(family).toLowerCase();
    if (value && text.includes(value)) families.add(value);
  }
  const qualifiers = new Set();
  for (const qualifier of options.productQualifiers || []) {
    const value = String(qualifier).toLowerCase();
    if (value && new RegExp(`(?:^|[^a-z])${value}(?:[^a-z]|$)`, 'i').test(text)) qualifiers.add(value);
  }
  const platforms = new Set();
  for (const platform of options.productPlatforms || []) {
    const value = String(platform).toLowerCase();
    if (value && new RegExp(`(?:^|[^a-z])${value}(?:[^a-z]|$)`, 'i').test(text)) platforms.add(value);
  }
  const numbers = new Set();
  const numberUnits = new Map();
  const timeNumbers = timeNumberSet(text);
  for (const match of text.matchAll(/(\d+(?:\.\d+)?)\s*(美元|欧元|英镑|港元|人民币|万亿|亿|万|%|％|元|辆|台|人|nm|mm|gb|tb|mb|kg|mah|hz|ghz|kw|w|g)?/g)) {
    const token = normalizeNumberToken(match[1]);
    if (isYearToken(token) || timeNumbers.has(token)) continue;
    numbers.add(token);
    if (match[2]) numberUnits.set(token, match[2].toLowerCase());
  }
  const anchors = new Set();
  for (const match of text.matchAll(/[a-z]+[-_]?\d+[a-z0-9.]*|\d+(?:\.\d+)?[a-z]+/g)) {
    anchors.add(match[0].replace(/[-_]/g, ''));
  }
  return { families, qualifiers, platforms, numbers, numberUnits, anchors };
}

// 数量单位：允许 50 万 vs 50.2 万这类四舍五入差异；型号、制程、版本数字不适用。
const QUANTITY_UNITS = new Set(['万', '亿', '%', '％', '元', '辆', '台', '人', '美元', '欧元', '英镑', '港元', '人民币']);

// 「万」「亿」先折算成绝对值，只为选取容差档；其余单位按原值比较。
const QUANTITY_UNIT_SCALE = new Map([
  ['万', 1e4],
  ['亿', 1e8],
]);

// 默认容差档（VTY-12）：较大一侧达到 100 万取 1%，其下取 2%。阈值含等号。
const DEFAULT_QUANTITY_TIERS = [
  { minMagnitude: 1000000, threshold: 0.01 },
  { minMagnitude: 0, threshold: 0.02 },
];

// 默认型号后缀闭集（VTY-12）：ti / super / x3d / xt / xtx。
const DEFAULT_MODEL_SUFFIXES = ['ti', 'super', 'x3d', 'xt', 'xtx'];

// 相对差 |a-b|/max(|a|,|b|)：阈值含等号，所以 100 万对 101 万判为相近。
function quantityRelativeDifference(a, b) {
  const base = Math.max(Math.abs(a), Math.abs(b), 1);
  return Math.abs(a - b) / base;
}

// 按数量级选容差档：较大一侧达到 100 万取 1%，其下取 2%。配置优先。
function quantityTolerance(magnitude, options = {}) {
  const tiers = options.quantityTolerance?.tiers?.length
    ? options.quantityTolerance.tiers
    : activeFilters?.quantityTolerance?.tiers?.length
      ? activeFilters.quantityTolerance.tiers
      : DEFAULT_QUANTITY_TIERS;
  let threshold = null;
  let best = -Infinity;
  for (const tier of tiers) {
    const min = Number(tier.minMagnitude ?? 0);
    const value = Number(tier.threshold);
    if (!Number.isFinite(value)) continue;
    // 档位按 minMagnitude 从大到小匹配：量级越大用越紧的阈值。
    if (magnitude >= min && min > best) {
      best = min;
      threshold = value;
    }
  }
  return threshold ?? 0.02;
}

// 同一单位下两个数量是否相近：相对差不超过按数量级选出的阈值。
// 1000 万与 1019 万因此分开（1.9% > 1%），4 万与 4.05 万仍然相近。
function quantityValuesClose(valueA, unitA, valueB, unitB, options = {}) {
  if (unitA !== unitB) return false;
  const scale = QUANTITY_UNIT_SCALE.get(unitA) ?? 1;
  const a = Math.abs(valueA * scale);
  const b = Math.abs(valueB * scale);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return quantityRelativeDifference(a, b) <= quantityTolerance(Math.max(a, b), options);
}

function quantityEquivalent(a, b, options = {}) {
  for (const x of a.numbers) {
    const unit = a.numberUnits.get(x);
    if (!QUANTITY_UNITS.has(unit)) continue;
    for (const y of b.numbers) {
      if (b.numberUnits.get(y) !== unit) continue;
      const nx = Number(x);
      const ny = Number(y);
      if (!Number.isFinite(nx) || !Number.isFinite(ny)) continue;
      if (quantityValuesClose(nx, unit, ny, unit, options)) return true;
    }
  }
  return false;
}

// ---- 型号后缀（VTY-12）----
// 闭集只认「紧跟型号数字」的完整后缀：RTX 5090 Ti、RTX 5090-Ti、5090ti 都是 ti；
// 「预告亮相 Super Bowl」里的 Super 后面没有型号数字，不算后缀。
// 基础型号相同而后缀集合不同（含只有一侧有后缀），必须在近重复判定前分开。
function modelSuffixChains(title = '', options = {}) {
  const suffixes = new Set(
    (options.modelSuffixes ?? activeFilters?.modelSuffixes ?? DEFAULT_MODEL_SUFFIXES)
      .map((suffix) => String(suffix).toLowerCase()),
  );
  const chains = new Map();
  if (suffixes.size === 0) return chains;
  const text = String(title).toLowerCase().normalize('NFKC');
  // 切出含数字的型号 token：5090、5090ti、9800x3d、su7。
  for (const tokenMatch of text.matchAll(/[a-z0-9]*\d+(?:\.\d+)*[a-z0-9]*/g)) {
    const token = tokenMatch[0];
    const chain = [];
    let base = token;
    // 先剥离紧贴在末尾的后缀（5090ti、9800x3d）。
    for (;;) {
      const hit = [...suffixes]
        .filter((suffix) => suffix.length < base.length && base.endsWith(suffix))
        .sort((a, b) => b.length - a.length)[0];
      if (!hit) break;
      const candidate = base.slice(0, base.length - hit.length);
      if (!/\d/.test(candidate)) break;
      chain.unshift(hit);
      base = candidate;
    }
    if (chain.length === 0) {
      // 再看分开的下一个 token（5090 Ti、5090-Ti、5090 Ti Super）。
      const rest = text.slice(tokenMatch.index + token.length);
      const next = /^[\s\-‐‑]+([a-z][a-z0-9]{0,7})/.exec(rest);
      if (next && suffixes.has(next[1])) {
        chain.push(next[1]);
        let position = tokenMatch.index + token.length + next[0].length;
        for (;;) {
          const more = /^[\s\-‐‑]*([a-z][a-z0-9]{0,7})/.exec(text.slice(position));
          if (!more || !suffixes.has(more[1])) break;
          chain.push(more[1]);
          position += more[0].length;
        }
      }
    }
    const merged = new Set([...(chains.get(base) || []), ...chain]);
    chains.set(base, [...merged].sort());
  }
  return chains;
}

function modelSuffixConflict(chainsA, chainsB) {
  for (const [base, chainA] of chainsA) {
    const chainB = chainsB.get(base);
    if (!chainB) continue;
    if (chainA.join('|') !== chainB.join('|')) return base;
  }
  return null;
}

// ---- 交付报道判断（VTY-12）----
// 双方都明确写「交付」才进入判断；单侧未标明范围或期间不拦截，也不进补充判断。
function deliveryProfile(title = '', options = {}) {
  const rules = options.deliveryRules ?? activeFilters?.deliveryRules ?? {};
  const keywords = rules.keywords || ['交付'];
  const scopeTotals = rules.scopeTotals || ['全系'];
  const text = String(title).normalize('NFKC');
  const lower = text.toLowerCase();
  const mentionsDelivery = keywords.some((keyword) => lower.includes(String(keyword).toLowerCase()));
  const brands = new Set();
  for (const entity of [...(options.cnEntities || []), ...(options.enEntities || [])]) {
    const value = String(entity).toLowerCase();
    if (value && lower.includes(value)) brands.add(value);
  }
  let scopeType = 'unmarked';
  let scopeKey = '';
  if (scopeTotals.some((marker) => text.includes(marker))) {
    scopeType = 'total';
    scopeKey = 'total';
  } else {
    const models = new Set();
    for (const family of options.productFamilies || []) {
      const value = String(family).toLowerCase();
      if (value && lower.includes(value)) models.add(value);
    }
    for (const model of lower.matchAll(/[a-z]{1,6}\d{1,4}[a-z]?/g)) models.add(model[0]);
    if (models.size > 0) {
      scopeType = 'model';
      scopeKey = [...models].sort().join('+');
    }
  }
  const period = { stated: false, month: null, year: null };
  const yearMonth = /(\d{4})\s*年\s*(\d{1,2})\s*月/.exec(text);
  const monthOnly = /(\d{1,2})\s*月/.exec(text);
  if (yearMonth) {
    period.stated = true;
    period.year = Number(yearMonth[1]);
    period.month = Number(yearMonth[2]);
  } else if (monthOnly) {
    period.stated = true;
    period.month = Number(monthOnly[1]);
  }
  const quantities = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(万|亿)?\s*辆/g)].map((item) =>
    Number(item[1]) * (item[2] === '万' ? 1e4 : item[2] === '亿' ? 1e8 : 1),
  );
  return {
    mentionsDelivery,
    brands,
    scopeType,
    scopeKey,
    period,
    quantity: quantities.length === 1 ? quantities[0] : null,
  };
}

// 交付判断的三种结果：
//   conflict  范围互斥、期间冲突或交付量越过容差 → 先拦下，不合并；
//   eligible  范围与期间都明确、交付量在容差内、关键词强重叠 → 补充合并，原因 delivery-quantity；
//   none      不满足上述条件，沿用既有匹配规则。
function deliveryDecision(a, b, options = {}) {
  const profileA = deliveryProfile(a, options);
  const profileB = deliveryProfile(b, options);
  if (!profileA.mentionsDelivery || !profileB.mentionsDelivery) return { state: 'none' };
  const sameBrand = [...profileA.brands].some((brand) => profileB.brands.has(brand));
  if (!sameBrand) return { state: 'none' };

  // 范围互斥：双方都写明范围且不一致（品牌总量对车型、车型对车型）。
  const scopeStated = profileA.scopeType !== 'unmarked' && profileB.scopeType !== 'unmarked';
  if (scopeStated && profileA.scopeKey !== profileB.scopeKey) {
    return { state: 'conflict', reason: 'delivery-scope-conflict' };
  }

  // 期间冲突：双方都写明报告月份或年份且互相矛盾。
  const periodA = profileA.period;
  const periodB = profileB.period;
  if (periodA.stated && periodB.stated) {
    if (periodA.month !== null && periodB.month !== null && periodA.month !== periodB.month) {
      return { state: 'conflict', reason: 'delivery-period-conflict' };
    }
    if (periodA.year !== null && periodB.year !== null && periodA.year !== periodB.year) {
      return { state: 'conflict', reason: 'delivery-period-conflict' };
    }
  }

  const bothMonths = periodA.stated && periodB.stated && periodA.month !== null && periodB.month !== null;
  // 只有一边写了年份时，靠其余月份相同不足以进入补充判断。
  const oneSidedYear = (periodA.year !== null) !== (periodB.year !== null);
  const periodConsistent = bothMonths && periodA.month === periodB.month && !oneSidedYear;

  // 范围与期间都明确一致时，交付量越过容差先拦下，避免型号数字代替交付量比较。
  if (scopeStated && periodConsistent && profileA.quantity !== null && profileB.quantity !== null) {
    if (!quantityValuesClose(profileA.quantity, '辆', profileB.quantity, '辆', options)) {
      return { state: 'conflict', reason: 'delivery-quantity-conflict' };
    }
  }

  if (!scopeStated || !periodConsistent) return { state: 'none' };
  if (profileA.quantity === null || profileB.quantity === null) return { state: 'none' };
  const tokensA = contentTokens(a);
  const tokensB = contentTokens(b);
  const shared = [...tokensA].filter((token) => tokensB.has(token));
  const keyword = tokensA.size && tokensB.size ? shared.length / Math.min(tokensA.size, tokensB.size) : 0;
  const strongKeyword = options.strongKeywordOverlap ?? 0.60;
  if (keyword < strongKeyword) return { state: 'none' };
  return { state: 'eligible', reason: 'delivery-quantity', keyword };
}

function productCompatible(a, b, options = {}) {
  if (a.platforms.size && b.platforms.size) {
    const sharedPlatforms = [...a.platforms].filter((platform) => b.platforms.has(platform));
    if (sharedPlatforms.length === 0) return false;
  }
  if (a.families.size && b.families.size) {
    const sharedFamilies = [...a.families].filter((family) => b.families.has(family));
    if (sharedFamilies.length === 0) return false;
    const onlyA = [...a.qualifiers].filter((qualifier) => !b.qualifiers.has(qualifier));
    const onlyB = [...b.qualifiers].filter((qualifier) => !a.qualifiers.has(qualifier));
    if (onlyA.length > 0 || onlyB.length > 0) return false;
  }
  // 型号数字与字母锚点即使没有产品线命中也要比较：H200/B200、3nm/2nm、RTX 6090/6080。
  // 数量型数字（万/亿/元/辆等）允许四舍五入级差异：50 万 vs 50.2 万是同一销量。
  if (a.numbers.size && b.numbers.size) {
    const sharedNumbers = [...a.numbers].filter((number) => b.numbers.has(number));
    if (sharedNumbers.length === 0 && !quantityEquivalent(a, b, options)) return false;
  }
  if (a.anchors.size && b.anchors.size) {
    const sharedAnchors = [...a.anchors].filter((anchor) => b.anchors.has(anchor));
    if (sharedAnchors.length === 0) return false;
  }
  return true;
}

function overlapCoefficient(a, b) {
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap += 1;
  return overlap / Math.min(a.size, b.size);
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let overlap = 0;
  for (const token of a) if (b.has(token)) overlap += 1;
  return overlap / (a.size + b.size - overlap);
}

// 事件匹配：近重复优先；否则要求关键词重叠 + 实体重叠同时达标，或关键词强重叠。
function eventMatch(a, b, options = {}) {
  const nearDuplicate = options.nearDuplicate ?? 0.72;
  const minKeyword = options.minKeywordOverlap ?? 0.30;
  const minEntity = options.minEntityOverlap ?? 0.40;
  const strongKeyword = options.strongKeywordOverlap ?? 0.60;
  const bigram = titleSimilarity(normalizeTitle(a), normalizeTitle(b));
  const signatureA = productSignature(a, options);
  const signatureB = productSignature(b, options);
  const topicsA = eventTopics(a);
  const topicsB = eventTopics(b);
  const topics = [...new Set([...topicsA, ...topicsB])];

  // 同一产品线的不同型号 / 不同平台 / 不同代次，不是同一事件；近重复也不能绕过。
  if (!productCompatible(signatureA, signatureB, options)) {
    return { matched: false, reason: 'different-product', bigram, keyword: 0, entity: 0, topics };
  }
  // 事件主题不同（发布 vs 涨价、交付 vs 财报等）直接判不同事件。
  if (topicsA.size && topicsB.size) {
    const sharedTopics = [...topicsA].filter((topic) => topicsB.has(topic));
    if (sharedTopics.length !== topicsA.size || sharedTopics.length !== topicsB.size) {
      return { matched: false, reason: 'different-topic', bigram, keyword: 0, entity: 0, topics };
    }
  }
  // 型号后缀不同（VTY-12）：基础型号相同而后缀集合不同，或只有一侧有后缀。
  // 必须落在近重复之前，否则 RTX 5090 与 RTX 5090 Ti 会按标题近似度被判成同一条。
  const suffixBase = modelSuffixConflict(modelSuffixChains(a, options), modelSuffixChains(b, options));
  if (suffixBase) {
    return { matched: false, reason: 'different-model-suffix', bigram, keyword: 0, entity: 0, topics };
  }
  // 交付报道判断（VTY-12）：范围互斥、期间冲突或交付量越过容差，都先于近重复与关键词匹配拦下。
  const delivery = deliveryDecision(a, b, options);
  if (delivery.state === 'conflict') {
    return { matched: false, reason: delivery.reason, bigram, keyword: 0, entity: 0, topics };
  }
  if (bigram >= nearDuplicate) {
    return { matched: true, reason: 'near-duplicate', bigram, keyword: 1, entity: 1, topics };
  }
  // 交付补充判断（VTY-12）：范围与期间都明确、交付量在容差内、关键词强重叠时合并，
  // 原因写 delivery-quantity，归档 related[].reason 沿用该字段。
  if (delivery.state === 'eligible') {
    return { matched: true, reason: 'delivery-quantity', bigram, keyword: delivery.keyword, entity: 0, topics };
  }

  // 跨语言型号锚点（VTY-11）：两端命中同一「字母+数字」锚点即判同一事件。
  // 中文与英文报道的叙述词不重叠，但型号写法一致（rtx5090 / ios26.2 / mate80），
  // 因此锚点命中可以绕过关键词与实体重叠的门槛。
  // 纯中文表述（第三季度、罗曼空间望远镜）抽不出锚点，按口径不要求跨语言合并。
  const modelAnchor = sharedModelAnchor(modelAnchors(a), modelAnchors(b));
  if (modelAnchor) {
    return { matched: true, reason: 'model-anchor', bigram, keyword: 0, entity: 0, modelAnchor, topics };
  }

  const tokensA = contentTokens(a);
  const tokensB = contentTokens(b);
  const sharedKeywords = [...tokensA].filter((token) => tokensB.has(token));
  const keyword = tokensA.size && tokensB.size ? sharedKeywords.length / Math.min(tokensA.size, tokensB.size) : 0;
  const entitiesA = entityTokens(a, options);
  const entitiesB = entityTokens(b, options);
  const entity = jaccard(entitiesA, entitiesB);
  // 除公司/产品名外，至少还要共享一个事件主题词，避免「同公司不同事件」误并。
  const sharedTopic = sharedKeywords.some((token) => !entitiesA.has(token) && !entitiesB.has(token));
  const strongEntity = options.strongEntityOverlap ?? 0.60;
  const productFamilies = new Set((options.productFamilies || []).map((family) => String(family).toLowerCase()));
  const productPlatforms = new Set((options.productPlatforms || []).map((platform) => String(platform).toLowerCase()));
  const modelShared = [...entitiesA].some((token) => {
    if (!entitiesB.has(token) || token.startsWith('n:')) return false;
    return productFamilies.has(token) || productPlatforms.has(token) || (/[a-z]/.test(token) && /\d/.test(token));
  });
  const sharedEventTopic = [...topicsA].some((topic) => topicsB.has(topic));
  const matched =
    (keyword >= minKeyword && entity >= minEntity && sharedTopic) ||
    (keyword >= strongKeyword && entity >= strongEntity && modelShared && sharedEventTopic);
  const reason = matched
    ? keyword >= strongKeyword && entity >= strongEntity
      ? 'keyword+entity-strong'
      : 'keyword+entity'
    : 'none';
  return { matched, reason, bigram, keyword, entity, sharedTopic, topics };
}

function isDigestTitle(title = '') {
  return /早报|派早报|晚报|日报|周报|简报/.test(String(title));
}

function clusterNews(items, options = {}) {
  const clusters = [];
  for (const item of items) {
    // 早报/日报是多条事件的合集，不参与事件聚类，避免把整份摘要挂成主条。
    if (isDigestTitle(item.title)) {
      clusters.push({ main: item, related: [] });
      continue;
    }
    let placed = false;
    for (const cluster of clusters) {
      // 只聚合同一事件在不同来源的报道；同源相似标题可能是同公司不同事件。
      if (cluster.main.source === item.source || isDigestTitle(cluster.main.title)) continue;
      if (eventMatch(cluster.main.title, item.title, options).matched) {
        cluster.related.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) {
      // 已有簇的主条与本条不匹配，但簇里可能已有条目与本条是同一事件
      // （例如同一事件被多家报道、其中一条先入簇）。此时应挂到那个已有簇，
      // 而不是新开一个簇，否则同一事件会被拆成多条主条（VTY-11）。
      for (const cluster of clusters) {
        if (cluster.main.source === item.source || isDigestTitle(cluster.main.title)) continue;
        const hit = cluster.related.some((rel) =>
          eventMatch(rel.title, item.title, options).matched,
        );
        if (hit) {
          cluster.related.push(item);
          placed = true;
          break;
        }
      }
    }
    if (!placed) clusters.push({ main: item, related: [] });
  }
  return clusters;
}

// 归档写出：同簇的相关报道转成归档条目。
// reason 沿用 eventMatch 的判定原因，VTY-12 的交付补充判断会写 delivery-quantity，
// 归档 related[].reason 因此能直接统计交付补充判断的命中条数。
function relatedEntriesFor(cluster, options = {}) {
  if (!cluster) return [];
  return uniqueBy(cluster.related, itemKey)
    .filter((rel) => itemKey(rel) !== itemKey(cluster.main))
    .map((rel) => {
      const match = eventMatch(cluster.main.title, rel.title, options);
      return {
        title: rel.title,
        link: rel.link,
        source: rel.source,
        date: rel.date,
        score: Number((0.5 * match.bigram + 0.3 * match.keyword + 0.2 * match.entity).toFixed(3)),
        bigram: Number(match.bigram.toFixed(3)),
        keyword: Number(match.keyword.toFixed(3)),
        entity: Number(match.entity.toFixed(3)),
        reason: match.reason,
        topics: match.topics || [],
      };
    });
}

function itemKey(item) {
  return (item.link || '').toLowerCase() || normalizeTitle(item.title);
}

// VTY-44：选品逻辑抽成纯函数，不联网、不读环境、不写归档，便于固定 fixture 离线复跑。
// 门槛只判 cluster.main.summary；related 的摘要不参与。
function selectNews(input = {}, options = {}) {
  const clusters = input.clusters || [];
  const dedupFill = input.dedupFill || [];
  const dedupToday = input.dedupToday || [];
  const maxNews = options.maxNews ?? 10;
  const maxPerSource = options.maxPerSource ?? 2;
  const zhQuota = options.zhQuota ?? 6;
  const enQuota = options.enQuota ?? Math.max(0, maxNews - zhQuota);
  const summaryMin = options.summaryMin ?? SUMMARY_MIN_DEFAULT;
  const availableSources = options.availableSources ?? 0;

  const hasSummary = (item) => ((item && item.summary) || '').trim().length >= summaryMin;
  const summaryCandidateCount =
    clusters.filter((cluster) => hasSummary(cluster.main)).length
    + dedupFill.filter((item) => hasSummary(item)).length;
  const gateOn = summaryMin > 0 && summaryCandidateCount >= maxNews;

  const sourceWarnings = [];
  if (summaryMin > 0 && !gateOn) {
    sourceWarnings.push(`带摘要候选不足（${summaryCandidateCount} 条），已用无摘要条目补齐`);
  }

  // 门槛开启后，轮询、补位、旧条目补位、放宽单源上限四处都只用同一份「带摘要」集合。
  const clusterList = gateOn ? clusters.filter((cluster) => hasSummary(cluster.main)) : clusters;
  const fillList = gateOn ? dedupFill.filter((item) => hasSummary(item)) : dedupFill;
  const todayList = gateOn ? dedupToday.filter((item) => hasSummary(item)) : dedupToday;

  const selected = [];
  const perSourceCount = new Map();
  let zhCount = 0;
  let enCount = 0;
  let relaxedPerSourceCap = false;

  const groupBySource = (list) => {
    const map = new Map();
    for (const cluster of list) {
      const source = cluster.main.source;
      if (!map.has(source)) map.set(source, []);
      map.get(source).push(cluster);
    }
    // 同一来源优先取带「相关报道」的簇，让跨源同事件在当期就能展示。
    for (const clustersOfSource of map.values()) {
      clustersOfSource.sort((a, b) => b.related.length - a.related.length);
    }
    return map;
  };

  const rotatePick = (sourceGroups, quota, lang) => {
    const sources = [...sourceGroups.keys()];
    const nextIndex = new Map(sources.map((source) => [source, 0]));
    let guard = 0;
    let progress = true;
    while (progress && guard < 1000) {
      guard += 1;
      progress = false;
      for (const source of sources) {
        if (selected.length >= maxNews) return;
        if (lang === 'zh' && zhCount >= quota) return;
        if (lang === 'en' && enCount >= quota) return;
        const clustersOfSource = sourceGroups.get(source);
        const index = nextIndex.get(source);
        if (index >= clustersOfSource.length) continue;
        if ((perSourceCount.get(source) || 0) >= maxPerSource) continue;
        const cluster = clustersOfSource[index];
        nextIndex.set(source, index + 1);
        selected.push(cluster.main);
        perSourceCount.set(source, (perSourceCount.get(source) || 0) + 1);
        if (lang === 'zh') zhCount += 1;
        else enCount += 1;
        progress = true;
      }
    }
  };

  rotatePick(groupBySource(clusterList.filter((cluster) => cluster.main.lang === 'zh')), zhQuota, 'zh');
  rotatePick(groupBySource(clusterList.filter((cluster) => cluster.main.lang === 'en')), enQuota, 'en');

  const pickedKeys = new Set(selected.map(itemKey));
  const relatedKeys = new Set(clusters.flatMap((cluster) => cluster.related.map(itemKey)));

  // Fill remaining slots from unselected cluster mains, still respecting the per-source cap.
  for (const cluster of clusterList) {
    if (selected.length >= maxNews) break;
    if (pickedKeys.has(itemKey(cluster.main))) continue;
    if (relatedKeys.has(itemKey(cluster.main))) continue;
    if ((perSourceCount.get(cluster.main.source) || 0) >= maxPerSource) continue;
    selected.push(cluster.main);
    pickedKeys.add(itemKey(cluster.main));
    perSourceCount.set(cluster.main.source, (perSourceCount.get(cluster.main.source) || 0) + 1);
  }

  // Fall back to older (non-today) candidates if still short.
  for (const item of fillList) {
    if (selected.length >= maxNews) break;
    if (pickedKeys.has(itemKey(item))) continue;
    if (relatedKeys.has(itemKey(item))) continue;
    if ((perSourceCount.get(item.source) || 0) >= maxPerSource) continue;
    selected.push(item);
    pickedKeys.add(itemKey(item));
    perSourceCount.set(item.source, (perSourceCount.get(item.source) || 0) + 1);
  }

  // Last resort: relax the per-source cap if every source is already exhausted.
  if (selected.length < maxNews) {
    for (const item of todayList.concat(fillList)) {
      if (selected.length >= maxNews) break;
      if (pickedKeys.has(itemKey(item))) continue;
      if (relatedKeys.has(itemKey(item))) continue;
      if ((perSourceCount.get(item.source) || 0) >= maxPerSource) {
        relaxedPerSourceCap = true;
      }
      selected.push(item);
      pickedKeys.add(itemKey(item));
      perSourceCount.set(item.source, (perSourceCount.get(item.source) || 0) + 1);
    }
  }

  // 门槛开启但受单源上限/去重影响仍选不满时，用未过滤列表补齐并告警。
  // VTY-47：此处候选充足（summaryCandidateCount ≥ maxNews），说的是“选不满”，不是“候选不足”；
  // 补齐池未按摘要门槛过滤，补入的条目未必无摘要，所以整句不提“无摘要”。
  if (gateOn && selected.length < maxNews) {
    const selectedBeforeFill = selected.length;
    for (const item of dedupToday.concat(dedupFill)) {
      if (selected.length >= maxNews) break;
      if (pickedKeys.has(itemKey(item))) continue;
      if (relatedKeys.has(itemKey(item))) continue;
      selected.push(item);
      pickedKeys.add(itemKey(item));
      perSourceCount.set(item.source, (perSourceCount.get(item.source) || 0) + 1);
    }
    const filledCount = selected.length - selectedBeforeFill;
    const prefix =
      `带摘要候选受单源上限/去重限制未选满（候选 ${summaryCandidateCount} 条，选出 ${selectedBeforeFill} 条）`;
    sourceWarnings.push(
      filledCount > 0
        ? `${prefix}，已补齐 ${filledCount} 条`
        : `${prefix}，未补齐（补齐池无可用条目）`,
    );
  }

  const usedSourceCounts = selected.reduce((acc, item) => {
    acc[item.source] = (acc[item.source] || 0) + 1;
    return acc;
  }, {});
  const usedSources = Object.keys(usedSourceCounts);
  if (relaxedPerSourceCap) {
    const maxUsed = Math.max(0, ...Object.values(usedSourceCounts));
    const reason =
      availableSources < 4 ? '可用源不足，已放宽单源上限' : '可用条目不足，已放宽单源上限';
    sourceWarnings.push(
      `${reason}（可用源 ${availableSources} 个，实际使用 ${usedSources.length} 个，单源最多 ${maxUsed} 条）`,
    );
  }
  if (selected.length < maxNews) {
    sourceWarnings.push(`可用条目不足，仅产出 ${selected.length} 条`);
  }

  return {
    selected,
    stats: { summaryCandidateCount, relaxedPerSourceCap },
    sourceWarnings,
  };
}

async function collectNews(today) {
  const config = await loadNewsConfig();
  const maxPerSource = numberEnv('MAX_PER_SOURCE', config.maxPerSource || 2);
  const zhQuota = numberEnv('ZH_QUOTA', config.zhQuota || 6);
  const enQuota = numberEnv('EN_QUOTA', config.enQuota || Math.max(0, MAX_NEWS - zhQuota));
  const timeoutMs = numberEnv('SOURCE_TIMEOUT_MS', config.timeoutMs || 10000);
  const clusterOptions = {
    nearDuplicate: numberEnv('CLUSTER_THRESHOLD', config.clusterThreshold || 0.72),
    minKeywordOverlap: numberEnv('CLUSTER_MIN_KEYWORD_OVERLAP', config.clusterMinKeywordOverlap || 0.30),
    minEntityOverlap: numberEnv('CLUSTER_MIN_ENTITY_OVERLAP', config.clusterMinEntityOverlap || 0.40),
    strongKeywordOverlap: numberEnv('CLUSTER_STRONG_KEYWORD_OVERLAP', config.clusterStrongKeywordOverlap || 0.60),
    strongEntityOverlap: numberEnv('CLUSTER_STRONG_ENTITY_OVERLAP', config.clusterStrongEntityOverlap || 0.60),
  };
  const filters = await loadFilters();
  Object.assign(clusterOptions, {
    cnEntities: filters.cnEntities,
    enEntities: filters.enEntities,
    productFamilies: filters.productFamilies,
    productQualifiers: filters.productQualifiers,
    productPlatforms: filters.productPlatforms,
    // VTY-12：数量容差档、型号后缀闭集、交付判断规则从同一份配置读。
    quantityTolerance: filters.quantityTolerance,
    modelSuffixes: filters.modelSuffixes,
    deliveryRules: filters.deliveryRules,
  });
  resetFilterStats();
  selectionStats.availableSources = 0;
  selectionStats.relaxedPerSourceCap = false;

  const fetchSource = async (sourceDef) => {
    try {
      const { text, contentType } = await requestText(sourceDef.url, {
        timeout: sourceDef.timeoutMs || timeoutMs,
        accept: 'application/rss+xml, application/xml, text/xml',
      });
      const items = parseFeed(text, sourceDef.label, filters);
      if (items.length === 0) {
        const looksHtml = /^\s*(?:<!doctype html|<html)/i.test(text) || /text\/html/i.test(contentType);
        warnings.push(
          `${sourceDef.label} -> ${
            looksHtml
              ? `not RSS/Atom (content-type: ${contentType || 'text/html'})`
              : `no feed items parsed (content-type: ${contentType || 'unknown'})`
          }`,
        );
      }
      const kept = [];
      for (const item of items) {
        const promo = isPromotionalItem(item, filters);
        if (promo.promo) {
          recordPromoFiltered(item, promo.reason);
          continue;
        }
        kept.push(item);
      }
      return kept.map((item) => ({ ...item, lang: sourceDef.lang }));
    } catch (error) {
      warnings.push(`${sourceDef.label} -> ${error.message || String(error)}`);
      return [];
    }
  };

  const perSourceItems = await Promise.all(config.sources.map(fetchSource));
  selectionStats.availableSources = perSourceItems.filter((items) => items.length > 0).length;

  const todayItems = [];
  const fillItems = [];
  for (const items of perSourceItems) {
    const sorted = items.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    for (const item of sorted) {
      if (item.date === today) todayItems.push(item);
      else fillItems.push(item);
    }
  }

  const dedupToday = uniqueBy(todayItems, itemKey);
  const dedupFill = uniqueBy(fillItems, itemKey);
  const clusters = clusterNews(dedupToday, clusterOptions);

  const summaryMin = summaryMinFromEnv();
  const selection = selectNews(
    { clusters, dedupFill, dedupToday },
    {
      maxNews: MAX_NEWS,
      maxPerSource,
      zhQuota,
      enQuota,
      summaryMin,
      availableSources: selectionStats.availableSources,
    },
  );
  selectionStats.relaxedPerSourceCap = selection.stats.relaxedPerSourceCap;
  selectionStats.summaryCandidateCount = selection.stats.summaryCandidateCount;
  warnings.push(...selection.sourceWarnings);
  // VTY-44：门槛只记录在日志里，归档 schema 不变；候选不足仍通过 sourceWarnings 体现。
  console.log(
    `[daily-tech] selection summaryMin=${summaryMin} summaryCandidateCount=${selectionStats.summaryCandidateCount} relaxedPerSourceCap=${selectionStats.relaxedPerSourceCap}`,
  );

  const selected = selection.selected;
  const clusterByMain = new Map(clusters.map((cluster) => [itemKey(cluster.main), cluster]));
  return selected.map((main) => {
    const cluster = clusterByMain.get(itemKey(main));
    const related = relatedEntriesFor(cluster, clusterOptions);
    return related.length > 0 ? { ...main, related } : main;
  });
}

function cleanRepoDescription(input = '', repoName = '') {
  let value = clean(input)
    .replace(/^(?:Sponsor\s+)?Star\s+/i, '')
    .replace(/^Sponsor\s+/i, '')
    .trim();
  if (repoName) {
    const escaped = repoName.replace(/[|\\{}()[\]^$+*?.-]/g, '\\$&').replace('/', '\\s*/\\s*');
    value = value.replace(new RegExp(`^${escaped}\\s+`, 'i'), '').trim();
  }
  return value.replace(/^\s*[-:|]\s*/, '').replace(/\s+/g, ' ').trim();
}

function parseGithubTrending(html) {
  const articles = html.match(/<article\b[\s\S]*?<\/article>/gi) || [];
  return articles
    .map((article) => {
      const pathMatch = article.match(/<h2[\s\S]*?<a[^>]+href=["']\/([^"']+)["'][\s\S]*?<\/a>/i);
      const repoPath = pathMatch ? clean(pathMatch[1]).replace(/\s+/g, '') : '';
      if (!repoPath || !repoPath.includes('/')) return null;

      const descriptionMatch = article.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
      const languageMatch = article.match(/itemprop=["']programmingLanguage["'][^>]*>([\s\S]*?)<\/span>/i);
      const starsTodayMatch = article.match(/([\d,]+)\s+stars?\s+today/i);
      const totalStarsMatch = article.match(/href=["']\/[^"']+\/stargazers["'][\s\S]*?>([\s\S]*?)<\/a>/i);

      return {
        name: repoPath,
        url: `https://github.com/${repoPath}`,
        description: descriptionMatch ? truncate(cleanRepoDescription(descriptionMatch[1], repoPath), 150) : '',
        language: languageMatch ? clean(languageMatch[1]) : '',
        stars: totalStarsMatch ? clean(totalStarsMatch[1]).replace(/\s+/g, ' ') : '',
        starsToday: starsTodayMatch ? starsTodayMatch[1].replace(/,/g, '') : '',
        source: 'GitHub Trending',
      };
    })
    .filter(Boolean);
}

function repoChineseMeaning(repo) {
  const description = clean(repo.description || '');
  if (hasChinese(description)) return truncate(description, 110);

  const text = [repo.name, repo.description, repo.language].join(' ').toLowerCase();
  const tags = [];
  const add = (pattern, label) => {
    if (pattern.test(text) && !tags.includes(label)) tags.push(label);
  };

  add(/\b(ai|llm|large language|openai|chatgpt|claude|gemini|prompt|rag|agent|model|inference)\b/, 'AI / 大模型');
  add(/\b(image|video|audio|voice|speech|tts|vision|multimodal|diffusion)\b/, '多媒体生成与处理');
  add(/\b(web|browser|html|css|react|vue|next\.?js|frontend|ui|dashboard)\b/, '网页 / 前端体验');
  add(/\b(api|sdk|framework|library|toolkit|package|server|backend|service)\b/, '开发框架或工具库');
  add(/\b(cli|terminal|shell|command line|developer tool|devtool)\b/, '命令行与开发者工具');
  add(/\b(automation|workflow|orchestration|pipeline|scheduler)\b/, '自动化工作流');
  add(/\b(security|privacy|auth|encrypt|scan|vulnerability)\b/, '安全与隐私');
  add(/\b(kubernetes|docker|container|deploy|cloud|infra|observability|monitoring)\b/, '云原生 / 运维基础设施');
  add(/\b(database|postgres|mysql|sqlite|redis|vector|search|index|storage)\b/, '数据存储与检索');

  const language = repo.language ? `${repo.language} 项目` : '开源项目';
  if (tags.length > 0) return `${language}，主要方向：${tags.slice(0, 3).join('、')}。`;
  if (description) return `${language}，可理解为：围绕“${truncate(description, 54)}”的开源项目。`;
  return `${language}，用途需要打开仓库进一步查看。`;
}

async function githubSearchRepositories(query, label) {
  const params = new URLSearchParams({
    q: query,
    sort: 'stars',
    order: 'desc',
    per_page: '10',
  });

  const headers = {
    Accept: 'application/vnd.github+json, application/json',
  };
  if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;

  const data = await fetchJson(`https://api.github.com/search/repositories?${params}`, { headers });
  return (data.items || []).map((repo) => ({
    name: repo.full_name,
    url: repo.html_url,
    description: truncate(cleanRepoDescription(repo.description || '', repo.full_name), 150),
    language: repo.language || '',
    stars: String(repo.stargazers_count || 0),
    starsToday: '',
    source: label,
  }));
}

async function collectGithubHot(today) {
  let candidates = await source('GitHub Trending', async () => parseGithubTrending(await fetchText('https://github.com/trending?since=daily', { accept: 'text/html' })));
  candidates = candidates.concat(await source('GitHub Search created today', () => githubSearchRepositories(`created:>=${today}`, 'GitHub Search: created today')));
  candidates = candidates.concat(await source('GitHub Search pushed today', () => githubSearchRepositories(`pushed:>=${today} stars:>1000`, 'GitHub Search: pushed today')));

  const result = uniqueBy(candidates, (repo) => repo.name).slice(0, MAX_GITHUB);
  result.forEach((repo) => {
    repo.chineseMeaning = repoChineseMeaning(repo);
  });
  return result;
}

function firstString(record, fields) {
  for (const field of fields) {
    const value = record && record[field];
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number') return String(value);
  }
  return '';
}

function collectObjects(value, output = [], seen = new Set()) {
  if (!value || output.length > 500) return output;
  if (typeof value !== 'object') return output;
  if (seen.has(value)) return output;
  seen.add(value);

  if (Array.isArray(value)) {
    value.forEach((entry) => collectObjects(entry, output, seen));
    return output;
  }

  const title = firstString(value, ['title', 'name', 'text', 'content', 'summary']);
  const link = firstString(value, ['url', 'link', 'href', 'source_url', 'sourceUrl', 'external_url']);
  if (title || link) output.push(value);

  Object.values(value).forEach((entry) => collectObjects(entry, output, seen));
  return output;
}

async function collectBuilderSignals() {
  const feeds = [
    ['X', 'https://raw.githubusercontent.com/zarazhangrui/follow-builders/main/feed-x.json'],
    ['Blog', 'https://raw.githubusercontent.com/zarazhangrui/follow-builders/main/feed-blogs.json'],
    ['Podcast', 'https://raw.githubusercontent.com/zarazhangrui/follow-builders/main/feed-podcasts.json'],
  ];

  let candidates = [];
  for (const [kind, url] of feeds) {
    const items = await source(`follow-builders ${kind}`, async () => {
      const data = await fetchJson(url);
      return collectObjects(data).map((record) => {
        const title = firstString(record, ['title', 'name', 'text', 'content', 'summary']);
        const summary = firstString(record, ['summary', 'description', 'text', 'content', 'body']);
        const link = firstString(record, ['url', 'link', 'href', 'source_url', 'sourceUrl', 'external_url']);
        const author = firstString(record, ['author', 'creator', 'username', 'handle', 'source', 'site']);
        const publishedRaw = firstString(record, ['published_at', 'publishedAt', 'published', 'created_at', 'createdAt', 'date', 'updated_at']);
        return {
          title: truncate(title || summary, 90),
          summary: truncate(summary, 150),
          author,
          link,
          publishedRaw,
          date: dateKeyFrom(publishedRaw),
          source: `follow-builders ${kind}`,
        };
      }).filter((item) => item.title && item.link);
    });
    candidates = candidates.concat(items);
  }

  return uniqueBy(candidates, (item) => item.link || item.title).slice(0, MAX_BUILDERS);
}

function demandType(text) {
  const value = text.toLowerCase();
  if (/替代|alternative|instead of|replace/.test(value)) return '替代方案';
  if (/推荐|recommend|best|which/.test(value)) return '工具选型';
  if (/怎么|如何|how to|is there a way/.test(value)) return '操作难题';
  if (/自动|automation|workflow|script|bot/.test(value)) return '自动化需求';
  if (/贵|price|pricing|cost|expensive|cheap/.test(value)) return '价格敏感';
  if (/bug|error|failed|broken|issue/.test(value)) return '产品缺陷';
  return '潜在需求';
}

function opportunityFrom(text) {
  const type = demandType(text);
  const mapping = {
    替代方案: '整理竞品替代表、做迁移工具或对比页。',
    工具选型: '做细分场景榜单、决策助手或模板库。',
    操作难题: '做一键化工具、教程产品或自动化脚本。',
    自动化需求: '把重复流程封装成工作流、浏览器插件或轻量 SaaS。',
    价格敏感: '做低价替代、开源版本或按量付费方案。',
    产品缺陷: '针对高频缺陷做修复型小工具或兼容层。',
    潜在需求: '继续观察同类问题频次，寻找可产品化入口。',
  };
  return mapping[type];
}

function isLowQualityDemand(item) {
  const text = `${item.title || ''} ${item.summary || ''}`;
  if (/V2EX/.test(item.source || '') && /推广|开户|抽奖|低佣|证券|ETF|股票|返佣/.test(text)) return true;
  if (/^feature request$/i.test(clean(item.title || '')) && clean(item.summary || '').length < 40) return true;
  if (/comment-auto-bot|test feature|please add this feature/i.test(`${item.source || ''} ${text}`)) return true;
  return false;
}

function scoreDemand(item) {
  const text = `${item.title} ${item.summary || ''}`;
  let score = 35;
  if (/求|推荐|有没有|怎么|如何|太难用|替代|需求|想做/.test(text)) score += 25;
  if (/\b(recommend|alternative|tool|how to|is there|looking for|pain|problem|manual)\b/i.test(text)) score += 25;
  score += Math.min(25, Math.round(Math.log10(Number(item.points || 0) + Number(item.comments || 0) + 1) * 18));
  return Math.max(1, Math.min(100, score));
}

async function collectDemandSignals(today) {
  let candidates = [];

  const hnAsk = await source('Hacker News Ask HN', async () => {
    const data = await fetchJson('https://hn.algolia.com/api/v1/search_by_date?tags=ask_hn&hitsPerPage=30');
    return (data.hits || []).map((hit) => ({
      title: hit.title || '',
      summary: '',
      link: `https://news.ycombinator.com/item?id=${hit.objectID}`,
      source: 'Hacker News Ask HN',
      publishedRaw: hit.created_at || '',
      date: dateKeyFrom(hit.created_at),
      points: hit.points || 0,
      comments: hit.num_comments || 0,
    }));
  });
  candidates = candidates.concat(hnAsk);

  const githubIssues = await source('GitHub Issues demand search', async () => {
    const query = `"feature request" OR "would be nice" OR "is there a way" is:issue comments:>0 created:>=${today}`;
    const params = new URLSearchParams({
      q: query,
      sort: 'comments',
      order: 'desc',
      per_page: '10',
    });
    const headers = { Accept: 'application/vnd.github+json, application/json' };
    if (GITHUB_TOKEN) headers.Authorization = `Bearer ${GITHUB_TOKEN}`;
    const data = await fetchJson(`https://api.github.com/search/issues?${params}`, { headers });
    return (data.items || []).map((issue) => ({
      title: issue.title || '',
      summary: truncate(issue.body || '', 160),
      link: issue.html_url,
      source: `GitHub Issue · ${issue.repository_url?.split('/repos/')[1] || ''}`,
      publishedRaw: issue.created_at || '',
      date: dateKeyFrom(issue.created_at),
      points: issue.reactions?.total_count || 0,
      comments: issue.comments || 0,
    }));
  });
  candidates = candidates.concat(githubIssues);

  const v2exHot = await source('V2EX hot topics', async () => {
    const data = await fetchJson('https://www.v2ex.com/api/topics/hot.json');
    return (Array.isArray(data) ? data : []).map((topic) => ({
      title: topic.title || '',
      summary: topic.content_rendered || topic.content || '',
      link: topic.url || `https://www.v2ex.com/t/${topic.id}`,
      source: `V2EX · ${topic.node?.title || topic.node?.name || 'hot'}`,
      publishedRaw: topic.created ? new Date(topic.created * 1000).toISOString() : '',
      date: topic.created ? shanghaiDateKey(new Date(topic.created * 1000)) : '',
      points: 0,
      comments: topic.replies || 0,
    }));
  });
  candidates = candidates.concat(v2exHot);

  const demandPattern = /求|推荐|有没有|怎么|如何|太难用|替代|需求|想做|\b(recommend|alternative|tool|how to|is there|looking for|pain|problem|manual)\b/i;

  // VTY-30：质量门槛加在旁路之前。先挡课程练习/空壳模板/机器人报告（共享 isNoisyDemand），
  // 再走原有关键词或 GitHub 旁路（旁路保留，见 PRD v1.2 §6.4）。排除原因写构建日志，非静默丢弃。
  const deduped = uniqueBy(candidates, (item) => item.link || item.title).filter((item) => !isLowQualityDemand(item));
  const noiseDropped = deduped.filter((item) => isNoisyDemand(item));
  const noiseReasons = summarizeNoise(noiseDropped);
  const noiseRulesDetail = noiseDropped.reduce((acc, item) => {
    for (const rule of noisyDemandRules(item)) acc[rule] = (acc[rule] || 0) + 1;
    return acc;
  }, {});
  console.log(`[daily-tech] demand noise excluded=${noiseDropped.length} reasons=${JSON.stringify(noiseReasons)} rules=${JSON.stringify(noiseRulesDetail)}`);

  candidates = deduped
    .filter((item) => !isNoisyDemand(item))
    .filter((item) => demandPattern.test(`${item.title} ${item.summary || ''}`) || item.source.includes('GitHub Issue'))
    .map((item) => {
      const text = `${item.title} ${item.summary || ''}`;
      const type = demandType(text);
      return {
        ...item,
        summary: truncate(item.summary || '', 140),
        demandType: type,
        opportunity: opportunityFrom(text),
        score: scoreDemand(item),
      };
    })
    .sort((a, b) => b.score - a.score);

  const todayFirst = candidates.filter((item) => item.date === today);
  return uniqueBy(todayFirst.concat(candidates), (item) => item.link || item.title).slice(0, MAX_DEMANDS);
}

function buildMarkdown(report) {
  const lines = [];
  lines.push(`# 科技日报 · ${report.date}`);
  lines.push('');
  lines.push(`生成时间：${report.generatedAt}（${report.timezoneLabel}）`);
  lines.push('');
  lines.push(`## 科技新闻（${report.news.length} 条）`);
  lines.push('');
  if (report.news.length === 0) lines.push('暂无可用新闻。');
  report.news.forEach((item, index) => {
    lines.push(`### ${index + 1}. ${markdownLink(item.title, item.link)}`);
    lines.push('');
    lines.push(`- 来源：${[item.source, item.date || '日期未知'].filter(Boolean).join(' · ')}`);
    if (item.summary) lines.push(`- 摘要：${truncate(item.summary, 180)}`);
    if (item.related && item.related.length > 0) {
      lines.push(`- 相关报道：${item.related.map((rel) => markdownLink(rel.title, rel.link)).join('、')}`);
    }
    lines.push('');
  });

  lines.push(`## GitHub 热点（${report.githubHot.length} 个）`);
  lines.push('');
  if (report.githubHot.length === 0) lines.push('暂无可用 GitHub 热点。');
  report.githubHot.forEach((repo, index) => {
    const meta = [repo.language, repo.stars ? `Stars ${repo.stars}` : '', repo.starsToday ? `Today +${repo.starsToday}` : '', repo.source].filter(Boolean).join(' · ');
    lines.push(`### ${index + 1}. ${markdownLink(repo.name, repo.url)}`);
    lines.push('');
    lines.push(`- 元信息：${meta}`);
    if (repo.chineseMeaning) lines.push(`- 中文释义：${repo.chineseMeaning}`);
    if (repo.description) lines.push(`- 原文简介：${truncate(repo.description, 180)}`);
    lines.push('');
  });

  lines.push(`## AI Builders 动态（${report.builderSignals.length} 条）`);
  lines.push('');
  if (report.builderSignals.length === 0) lines.push('暂无可用动态。');
  report.builderSignals.forEach((item, index) => {
    lines.push(`### ${index + 1}. ${markdownLink(item.title, item.link)}`);
    lines.push('');
    lines.push(`- 来源：${[item.source, item.author, item.date || '日期未知'].filter(Boolean).join(' · ')}`);
    if (item.summary) lines.push(`- 摘要：${truncate(item.summary, 180)}`);
    lines.push('');
  });

  lines.push(`## 今日需求雷达（${report.demandSignals.length} 条）`);
  lines.push('');
  if (report.demandSignals.length === 0) lines.push('暂无可用需求信号。');
  report.demandSignals.forEach((item, index) => {
    lines.push(`### ${index + 1}. ${markdownLink(item.title, item.link)}`);
    lines.push('');
    lines.push(`- 需求强度：${item.score}/100`);
    lines.push(`- 痛点类型：${item.demandType}`);
    lines.push(`- 产品机会：${item.opportunity}`);
    lines.push(`- 来源：${[item.source, item.date || '日期未知'].filter(Boolean).join(' · ')}`);
    if (item.summary) lines.push(`- 原文摘要：${truncate(item.summary, 180)}`);
    lines.push('');
  });

  if (report.filterStats && (report.filterStats.promo?.count > 0 || report.filterStats.boilerplate?.count > 0)) {
    lines.push('## 过滤统计');
    lines.push('');
    lines.push(`- 推广/优惠码条目：${report.filterStats.promo?.count || 0} 条`);
    lines.push(`- 摘要样板清洗：${report.filterStats.boilerplate?.count || 0} 条`);
    lines.push('');
  }

  if (report.sourceWarnings.length > 0) {
    lines.push('## 数据源提示');
    lines.push('');
    report.sourceWarnings.forEach((warning) => lines.push(`- ${warning}`));
    lines.push('');
  }

  return lines.join('\n');
}

function cardText(content) {
  return {
    tag: 'div',
    text: {
      tag: 'lark_md',
      content,
    },
  };
}

function cardHeader(title, template = 'blue') {
  return {
    title: {
      tag: 'plain_text',
      content: title,
    },
    template,
  };
}

function buildFeishuCard(report) {
  const nl = '\n';
  const elements = [
    cardText(`**生成时间**：${report.generatedAt}（${report.timezoneLabel}）${nl}**今日概览**：科技新闻 ${report.news.length} 条 · GitHub 热点 ${report.githubHot.length} 个 · AI Builder ${report.builderSignals.length} 条 · 需求雷达 ${report.demandSignals.length} 条`),
    { tag: 'hr' },
    cardText('**科技新闻**'),
  ];

  for (const [index, item] of report.news.entries()) {
    const meta = [item.source, item.date || '日期未知'].filter(Boolean).join(' · ');
    elements.push(cardText(`**${index + 1}. ${larkLink(item.title, item.link)}**${nl}<font color="grey">${escapeLarkMd(meta)}</font>${item.summary ? `${nl}${escapeLarkMd(truncate(item.summary, 96))}` : ''}`));
  }

  elements.push({ tag: 'hr' }, cardText('**GitHub 热点**'));
  for (const [index, repo] of report.githubHot.entries()) {
    const meta = [repo.language, repo.stars ? `Stars ${repo.stars}` : '', repo.starsToday ? `Today +${repo.starsToday}` : '', repo.source].filter(Boolean).join(' · ');
    elements.push(cardText(`**${index + 1}. ${larkLink(repo.name, repo.url)}**${nl}<font color="grey">${escapeLarkMd(meta)}</font>${nl}**中文释义**：${escapeLarkMd(repo.chineseMeaning || repoChineseMeaning(repo))}${repo.description ? `${nl}<font color="grey">原文：${escapeLarkMd(truncate(repo.description, 96))}</font>` : ''}`));
  }

  elements.push({ tag: 'hr' }, cardText('**AI Builders 动态**'));
  if (report.builderSignals.length === 0) {
    elements.push(cardText('<font color="grey">暂无可用动态。</font>'));
  }
  for (const [index, item] of report.builderSignals.entries()) {
    const meta = [item.source, item.author, item.date || '日期未知'].filter(Boolean).join(' · ');
    elements.push(cardText(`**${index + 1}. ${larkLink(item.title, item.link)}**${nl}<font color="grey">${escapeLarkMd(meta)}</font>${item.summary ? `${nl}${escapeLarkMd(truncate(item.summary, 96))}` : ''}`));
  }

  elements.push({ tag: 'hr' }, cardText('**今日需求雷达**'));
  if (report.demandSignals.length === 0) {
    elements.push(cardText('<font color="grey">暂无可用需求信号。</font>'));
  }
  for (const [index, item] of report.demandSignals.entries()) {
    const meta = [item.source, item.date || '日期未知'].filter(Boolean).join(' · ');
    elements.push(cardText(`**${index + 1}. ${larkLink(item.title, item.link)}**${nl}<font color="grey">${escapeLarkMd(meta)} · 强度 ${item.score}/100</font>${nl}**痛点**：${escapeLarkMd(item.demandType)}${nl}**机会**：${escapeLarkMd(item.opportunity)}`));
  }

  elements.push({ tag: 'hr' });
  elements.push(cardText(`**归档保存**${nl}${escapeLarkMd(`${OUTPUT_DIR}/${report.date}.md`)} / ${escapeLarkMd(`${OUTPUT_DIR}/${report.date}.json`)}`));

  if (report.sourceWarnings.length > 0) {
    elements.push(cardText(`**数据源提示**${nl}<font color="grey">${escapeLarkMd(report.sourceWarnings.slice(0, 5).join('；'))}</font>`));
  }

  elements.push({
    tag: 'note',
    elements: [
      {
        tag: 'plain_text',
        content: '数据源：多来源科技媒体聚合（见 config/news-sources.json）及 GitHub Trending/Search、follow-builders、V2EX。标题可点击打开原文。',
      },
    ],
  });

  return {
    msg_type: 'interactive',
    card: {
      config: { wide_screen_mode: true },
      header: cardHeader(`科技日报 · ${report.date}`),
      elements,
    },
  };
}

async function sendFeishu(report) {
  // 通知失败不得影响出报（VTY-19）。
  // 归档文件在调用本函数之前就已经写好，本函数只返回结果、不抛错：
  // 抛错会让工作流的 run 步骤失败，随后的「Commit archive」步骤被跳过，
  // 当日归档就进不了仓库。一次 webhook 抖动不应该让一整期日报颗粒无收。
  if (!SEND_FEISHU) {
    console.log('SEND_FEISHU=false, skipped Feishu delivery.');
    return { attempted: false, delivered: false, reason: 'SEND_FEISHU=false，未要求发送' };
  }
  if (!FEISHU_WEBHOOK_URL) {
    console.log('FEISHU_WEBHOOK_URL is empty, skipped Feishu delivery.');
    return { attempted: false, delivered: false, reason: 'FEISHU_WEBHOOK_URL 未配置' };
  }

  const configuredTimeoutMs = Number(process.env.FEISHU_TIMEOUT_MS);
  const timeoutMs = Number.isInteger(configuredTimeoutMs) && configuredTimeoutMs > 0 && configuredTimeoutMs <= 2_147_483_647
    ? configuredTimeoutMs
    : 10_000;
  const signal = AbortSignal.timeout(timeoutMs);

  try {
    const response = await fetch(FEISHU_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildFeishuCard(report)),
      signal,
    });
    const text = await response.text();
    if (!response.ok) {
      const reason = `webhook 返回 HTTP ${response.status} ${response.statusText}: ${truncate(text, 180)}`;
      console.error(`Feishu delivery failed: ${reason}`);
      console.error('通知失败不影响出报：归档已写入，出报流程继续。');
      return { attempted: true, delivered: false, status: response.status, reason };
    }

    let data = {};
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
    if (data.code && data.code !== 0) {
      const reason = `webhook 业务码非 0：code=${data.code} msg=${data.msg || text}`;
      console.error(`Feishu delivery failed: ${reason}`);
      console.error('通知失败不影响出报：归档已写入，出报流程继续。');
      return { attempted: true, delivered: false, code: data.code, reason };
    }
    console.log('Feishu delivery succeeded.');
    return { attempted: true, delivered: true };
  } catch (error) {
    const reason = signal.aborted
      ? `飞书 webhook 请求超时（${timeoutMs} ms）`
      : `请求异常：${error && error.message ? error.message : String(error)}`;
    console.error(`Feishu delivery failed: ${reason}`);
    console.error('通知失败不影响出报：归档已写入，出报流程继续。');
    return { attempted: true, delivered: false, reason };
  }
}

async function main() {
  const date = shanghaiDateKey();
  const generatedAt = shanghaiDateTime();

  const [news, githubHot, builderSignals, demandSignals] = await Promise.all([
    collectNews(date),
    collectGithubHot(date),
    collectBuilderSignals(),
    collectDemandSignals(date),
  ]);

  const sourceCounts = news.reduce((acc, item) => {
    acc[item.source] = (acc[item.source] || 0) + 1;
    return acc;
  }, {});
  const filterStatsSnapshot = JSON.parse(JSON.stringify(filterStats));

  const report = {
    date,
    generatedAt,
    timezone: TIMEZONE,
    timezoneLabel: TIMEZONE_LABEL,
    // 生成方式：本地手动出报为 local-manual，工作流出报为 github-actions-schedule / github-actions-catchup。
    generatedBy: process.env.DAILY_TECH_GENERATED_BY || 'local-manual',
    newsCount: news.length,
    githubCount: githubHot.length,
    builderSignalCount: builderSignals.length,
    demandSignalCount: demandSignals.length,
    sourceCounts,
    sourcesUsed: Object.keys(sourceCounts).length,
    availableSources: selectionStats.availableSources,
    relaxedPerSourceCap: selectionStats.relaxedPerSourceCap,
    filterStats: filterStatsSnapshot,
    news,
    githubHot,
    builderSignals,
    demandSignals,
    sourceWarnings: warnings,
  };

  const markdown = buildMarkdown(report);
  await fs.mkdir(OUTPUT_DIR, { recursive: true });
  const mdPath = path.join(OUTPUT_DIR, `${date}.md`);
  const jsonPath = path.join(OUTPUT_DIR, `${date}.json`);
  await fs.writeFile(mdPath, markdown, 'utf8');
  await fs.writeFile(jsonPath, `${JSON.stringify({ ...report, markdown }, null, 2)}\n`, 'utf8');

  console.log(`Wrote ${OUTPUT_DIR}/${date}.md and ${OUTPUT_DIR}/${date}.json`);
  if (warnings.length > 0) {
    console.log(`Source warnings: ${warnings.length}`);
    warnings.forEach((warning) => console.log(`- ${warning}`));
  }

  // 通知与归档解耦（VTY-19）：归档先写，通知后发，通知失败不影响归档。
  // sendFeishu 只返回结果不抛错，所以通知失败时工作流不会挂，
  // 「Commit archive」步骤照常执行，当日归档仍然入库。
  const notification = await sendFeishu(report);

  // 把通知结果回写到归档 JSON，这样当日是否发出过通知在归档里就能查，
  // 不必去翻工作流日志（AC-02）。Markdown 不变，它不含这个字段。
  await fs.writeFile(jsonPath, `${JSON.stringify({ ...report, markdown, notification }, null, 2)}\n`, 'utf8');
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

export {
  clean,
  cleanSummary,
  clusterNews,
  contentTokens,
  deliveryDecision,
  deliveryProfile,
  entityTokens,
  eventMatch,
  fetchText,
  isPromotionalItem,
  loadFilters,
  loadNewsConfig,
  modelSuffixChains,
  normalizeTitle,
  parseFeed,
  quantityRelativeDifference,
  quantityTolerance,
  quantityValuesClose,
  relatedEntriesFor,
  requestText,
  selectNews,
  summaryMinFromEnv,
  titleSimilarity,
};
