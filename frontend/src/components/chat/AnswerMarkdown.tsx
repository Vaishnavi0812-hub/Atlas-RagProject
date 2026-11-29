import { memo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { AnswerSource } from "@/lib/api";
import { cn } from "@/lib/cn";

const CITE_HREF = "#cite-";

/** Turn [n] markers into links the renderer can replace with citation chips. */
function linkCitations(text: string, count: number): string {
  return text.replace(/\[(\d{1,3})\](?!\()/g, (match, n) =>
    Number(n) >= 1 && Number(n) <= count ? `[${n}](${CITE_HREF}${n})` : match,
  );
}

export const AnswerMarkdown = memo(function AnswerMarkdown({
  content,
  sources,
  onCite,
  streaming,
}: {
  content: string;
  sources: AnswerSource[];
  onCite: (source: AnswerSource) => void;
  streaming?: boolean;
}) {
  return (
    <div className={cn("atlas-prose", streaming && "atlas-streaming")}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a({ href, children }) {
            if (href?.startsWith(CITE_HREF)) {
              const n = Number(href.slice(CITE_HREF.length));
              const source = sources[n - 1];
              return (
                <button
                  type="button"
                  onClick={() => source && onCite(source)}
                  title={source ? `${source.filename}${source.page_number ? ` · p.${source.page_number}` : ""}` : undefined}
                  className="mx-0.5 inline-flex h-[1.15rem] min-w-[1.15rem] -translate-y-px items-center justify-center rounded bg-persimmon-100 px-1 align-middle font-mono text-[0.65rem] font-semibold text-persimmon-600 transition-colors hover:bg-persimmon-500 hover:text-white"
                >
                  {n}
                </button>
              );
            }
            return (
              <a href={href} target="_blank" rel="noreferrer noopener" className="text-cobalt-700 underline underline-offset-2">
                {children}
              </a>
            );
          },
        }}
      >
        {linkCitations(content, sources.length)}
      </ReactMarkdown>
    </div>
  );
});
