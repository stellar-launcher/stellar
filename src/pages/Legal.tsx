import { Fragment, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { FileText } from "@/components/icons";
import { LEGAL_DOCS, LEGAL_EFFECTIVE, LEGAL_VERSION } from "@/legal/documents";
import { EmptyState } from "@/components/ui/Controls";
import { api } from "@/services/api";
import { attempt } from "@/utils/attempt";

export function LegalPage() {
  const { doc } = useParams();
  const d = doc ? LEGAL_DOCS.find((x) => x.id === doc) : undefined;

  return (
    <div className="page">
      <div className="page-header">
        <div>
          {d && <p className="faint"><Link to="/legal">Legal</Link></p>}
          <h1 className="page-title">{d ? d.title : "Legal"}</h1>
          <p className="page-subtitle">
            Version {LEGAL_VERSION} from {LEGAL_EFFECTIVE}
          </p>
        </div>
      </div>
      {doc && !d ? (
        <EmptyState title="Document not found" action={<Link className="btn" to="/legal">All documents</Link>} />
      ) : d ? (
        <article className="doc">{renderDoc(d.body)}</article>
      ) : (
        <div className="grid-auto">
          {LEGAL_DOCS.map((x) => (
            <Link key={x.id} to={`/legal/${x.id}`} className="card" style={{ display: "flex", gap: 12, alignItems: "flex-start", color: "inherit", textDecoration: "none" }}>
              <FileText size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
              <div>
                <div style={{ fontWeight: 600 }}>{x.title}</div>
                <div className="faint">{x.summary}</div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** Renders the small Markdown subset used in src/legal/documents.ts. */
export function renderDoc(src: string): ReactNode[] {
  const out: ReactNode[] = [];
  const blocks = src.trim().split(/\n\s*\n/);
  blocks.forEach((block, bi) => {
    const lines = block.split("\n").filter((l) => l.trim());
    let para: string[] = [];
    let list: string[] = [];
    const flush = () => {
      if (para.length) out.push(<p key={`p${bi}-${out.length}`}>{inline(para.join(" "))}</p>);
      if (list.length)
        out.push(
          <ul key={`u${bi}-${out.length}`}>
            {list.map((li, i) => (
              <li key={i}>{inline(li)}</li>
            ))}
          </ul>,
        );
      para = [];
      list = [];
    };
    for (const l of lines) {
      if (l.startsWith("## ")) {
        flush();
        out.push(<h2 key={`h${bi}-${out.length}`}>{l.slice(3)}</h2>);
      } else if (l.startsWith("- ")) {
        if (para.length) flush();
        list.push(l.slice(2));
      } else {
        if (list.length) flush();
        para.push(l.trim());
      }
    }
    flush();
  });
  return out;
}

function inline(s: string): ReactNode {
  // **bold**, `code` and GitHub addresses
  const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`|github\.com(?:\/[\w-]+)+)/g);
  return parts.map((p, i) =>
    p.startsWith("github.com/") ? (
      <button key={i} type="button" className="doc__link" onClick={() => void attempt(api.openExternal(`https://${p}`))}>
        {p}
      </button>
    ) : p.startsWith("**") ? <strong key={i}>{p.slice(2, -2)}</strong> : p.startsWith("`") ? <code key={i}>{p.slice(1, -1)}</code> : <Fragment key={i}>{p}</Fragment>,
  );
}
