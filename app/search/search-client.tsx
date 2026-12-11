"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { SearchEntry, SearchManifest, SearchShard } from "@/lib/search-index";

type RecentIssue = { date: string; label: string };

type Props = {
  recent: RecentIssue[];
};

const MIN_QUERY = 2;

type Phase = "idle" | "short" | "loading" | "done";

export default function SearchClient({ recent }: Props) {
  const [query, setQuery] = useState("");
  // 挂载后才允许把关键词写回 URL（SSR 首屏初值保持空串，避免水合不一致）。
  const [urlReady, setUrlReady] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [results, setResults] = useState<SearchEntry[]>([]);
  const [loaded, setLoaded] = useState(0);
  const [totalShards, setTotalShards] = useState(0);
  const manifestRef = useRef<SearchManifest | null>(null);
  const requestRef = useRef(0);

  // 挂载后读一次 ?q=，写进同一个 query state：
  // 下面 [query] 的既有副作用会自动跑同一套分片检索，不新增第二条检索路径（PRD §5.1）。
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setQuery((params.get("q") || "").trim());
    setUrlReady(true);
  }, []);

  // 输入变化时把关键词同步回 URL：链接可分享、刷新可复现（PRD §5.2）。
  // 用 replaceState 而不是 pushState：每敲一个字压一条历史会逼着读者按十几次才退得出去。
  useEffect(() => {
    if (!urlReady) return;
    const params = new URLSearchParams(window.location.search);
    const value = query.trim();
    if (value) params.set("q", value);
    else params.delete("q");
    // URLSearchParams 把空格编成 +，这里换成 %20，保证 decodeURIComponent 后与输入框逐字相同。
    const search = params.toString().replace(/\+/g, "%20");
    const url = `${window.location.pathname}${search ? `?${search}` : ""}${window.location.hash}`;
    window.history.replaceState(null, "", url);
  }, [query, urlReady]);

  useEffect(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

    // 少于 2 个字符：不发任何请求（连清单也不取），回到提示或初始态（AC-03）。
    if (words.length === 0) {
      requestRef.current += 1;
      setPhase("idle");
      setResults([]);
      setLoaded(0);
      setTotalShards(0);
      return;
    }
    if (query.trim().length < MIN_QUERY) {
      requestRef.current += 1;
      setPhase("short");
      setResults([]);
      setLoaded(0);
      setTotalShards(0);
      return;
    }

    const requestId = ++requestRef.current;
    const alive = () => requestRef.current === requestId;
    let matched: SearchEntry[] = [];
    setPhase("loading");
    setResults([]);
    setLoaded(0);

    const matches = (entry: SearchEntry) => {
      const haystack = `${entry.title} ${entry.summary}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    };

    (async () => {
      try {
        let manifest = manifestRef.current;
        if (!manifest) {
          const res = await fetch("/search/index.json");
          if (!res.ok) throw new Error(`清单 ${res.status}`);
          manifest = (await res.json()) as SearchManifest;
          manifestRef.current = manifest;
        }
        if (!alive()) return;
        setTotalShards(manifest.shards.length);

        // 从最新月份倒序加载，先出近期结果，其余分片后台补齐。
        const shards = [...manifest.shards].reverse();
        for (const shard of shards) {
          const res = await fetch(`/search/${shard.file}`);
          if (!res.ok) continue;
          const data = (await res.json()) as SearchShard;
          if (!alive()) return;
          matched = matched.concat(data.items.filter(matches));
          setResults([...matched]);
          setLoaded((n) => n + 1);
        }
        if (alive()) setPhase("done");
      } catch {
        if (alive()) setPhase("done");
      }
    })();

    return () => {
      requestRef.current += 1;
    };
  }, [query]);

  const showingResults = phase === "loading" || phase === "done";

  return (
    <>
      <section className="hero searchHero">
        <div className="shell">
          <p className="eyebrow">Search</p>
          <h1>主题检索</h1>
          <p className="lead">
            输入关键词，跨全部归档期回查科技新闻、GitHub 热点、AI Builders 动态与需求雷达。
            多词以空格分隔，全部命中才算命中；标题与摘要做大小写不敏感的子串匹配。
          </p>
          <label className="searchLabel" htmlFor="site-search">
            关键词
          </label>
          <input
            id="site-search"
            className="searchInput"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="例如 DeepSeek、盘古、Nano Banana"
            autoComplete="off"
          />
          {phase === "short" ? <p className="searchHint">至少输入 2 个字符</p> : null}
        </div>
      </section>

      <section className="contentBand">
        <div className="shell">
          {!showingResults ? (
            <>
              <div className="sectionTitle tight">
                <h2>最近 20 期</h2>
                <p>还没输入关键词时，从这里按期回看</p>
              </div>
              <div className="recentIssues">
                {recent.map((issue) => (
                  <a className="recentIssue" href={`/report/${issue.date}`} key={issue.date}>
                    {issue.label}
                  </a>
                ))}
              </div>
              <p className="searchHint">
                <Link href="/">返回首页</Link>
              </p>
            </>
          ) : (
            <>
              <div className="sectionTitle tight">
                <h2>检索结果</h2>
                <p>
                  {phase === "loading"
                    ? `已扫描 ${loaded}/${totalShards || "?"} 个月份…`
                    : `${results.length} 条 · 日期倒序`}
                </p>
              </div>
              {results.length === 0 && phase === "done" ? (
                <div className="searchEmpty">
                  <p>没有匹配的条目</p>
                  <p>
                    <Link href="/">返回首页</Link>
                  </p>
                </div>
              ) : (
                <div className="itemStack">
                  {results.map((entry, index) => (
                    <article className="itemCard" key={`${entry.link}-${index}`}>
                      <span className="index">{String(index + 1).padStart(2, "0")}</span>
                      <h3>
                        <a href={entry.link}>{entry.title || "(无标题)"}</a>
                      </h3>
                      {entry.summary ? <p>{entry.summary}</p> : null}
                      <div className="metaLine">
                        <span>{entry.date}</span>
                        <span>{entry.kind}</span>
                        {entry.source ? <span>{entry.source}</span> : null}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}
