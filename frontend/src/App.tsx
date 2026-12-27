import { useState } from 'react';
import {
  Activity,
  ArrowDownToLine,
  ArrowRight,
  Box,
  Boxes,
  Check,
  ChevronRight,
  Circle,
  CircleCheck,
  Code2,
  Container,
  Cpu,
  FileCode2,
  Fingerprint,
  GitBranch,
  Github,
  Layers3,
  ListChecks,
  LoaderCircle,
  LockKeyhole,
  Network,
  Play,
  ScanLine,
  Shield,
  ShieldCheck,
  SlidersHorizontal,
  SquareTerminal,
  Terminal,
  Upload,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  api,
  downloadBundle,
  type Audit,
  type Remediation,
  type Target,
} from './api';
import './styles.css';

const stages = [
  {
    id: 'static',
    title: 'Static rules',
    desc: 'Inspect source, tool schemas and permissions.',
    icon: FileCode2,
  },
  {
    id: 'boot',
    title: 'Docker sandbox boot',
    desc: 'Prepare an isolated, resource-limited container.',
    icon: Container,
  },
  {
    id: 'checks',
    title: 'Compliance boundary checks',
    desc: 'Probe workspace, input and privilege boundaries.',
    icon: ScanLine,
  },
  {
    id: 'mapping',
    title: 'OWASP mapping',
    desc: 'Map findings to the Agentic Top 10.',
    icon: Fingerprint,
  },
];
const targets = [
  { id: 'demo', label: 'Demo preset', icon: Box },
  { id: 'github', label: 'GitHub repository', icon: Github },
  { id: 'config', label: 'Upload JSON', icon: Upload },
] as const;
type Kind = Target['kind'];
function Illustration() {
  return (
    <div className="art" aria-hidden="true">
      <div className="blueprint" />
      <div className="orbit o1" />
      <div className="orbit o2" />
      <div className="stack">
        {[0, 1, 2].map((n) => (
          <div className={'plate plate' + n} key={n}>
            <i />
            <i />
            <i />
          </div>
        ))}
        <div className="cube">
          <b className="top" />
          <b className="west" />
          <b className="east" />
        </div>
      </div>
      <span className="axis ax1">+</span>
      <span className="axis ax2">+</span>
      <span className="art-label">
        <i /> ISOLATED RUNTIME
      </span>
    </div>
  );
}
function Badge({ text }: { text: string }) {
  return <span className={'badge ' + text.toLowerCase()}>{text}</span>;
}
export function App() {
  const [kind, setKind] = useState<Kind>('demo'),
    [url, setUrl] = useState(''),
    [file, setFile] = useState<{ name: string; content: string }>();
  const [audit, setAudit] = useState<Audit>(),
    [result, setResult] = useState<Remediation>(),
    [busy, setBusy] = useState<'' | 'scan' | 'patch'>('');
  const [stage, setStage] = useState(''),
    [error, setError] = useState(''),
    [selected, setSelected] = useState(''),
    [tab, setTab] = useState<'checks' | 'findings' | 'patch'>('checks');
  const [events, setEvents] = useState<string[]>([]);
  const reset = () => {
    setAudit(undefined);
    setResult(undefined);
    setStage('');
    setError('');
    setSelected('');
    setEvents([]);
    setTab('checks');
  };
  const progress = (s: string) => {
    setStage(s);
    setEvents((prev) => (prev.includes(s) ? prev : [...prev, s]));
  };
  const scan = async () => {
    reset();
    setBusy('scan');
    try {
      if (kind === 'config' && !file)
        throw new Error('Choose an MCP config JSON file.');
      if (
        kind === 'github' &&
        !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(url.trim())
      )
        throw new Error('Enter a public GitHub repository URL.');
      const target: Target =
        kind === 'demo'
          ? { kind }
          : kind === 'github'
            ? { kind, url: url.trim() }
            : { kind, content: file!.content };
      const data = await api.scan(target, progress);
      setAudit(data);
      setSelected(data.report.findings[0]?.id ?? '');
      setTab(data.checks.length ? 'checks' : 'findings');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Scan failed.');
    } finally {
      setBusy('');
    }
  };
  const patch = async () => {
    if (!audit || !selected) return;
    setBusy('patch');
    setError('');
    setResult(undefined);
    try {
      const data = await api.patch(audit.report.auditId, selected, progress);
      setResult(data);
      setTab('patch');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Remediation failed.');
    } finally {
      setBusy('');
    }
  };
  const baseline = audit?.checks ?? [],
    after = result?.checks ?? [];
  const failures = baseline.filter((c) => c.outcome === 'failed').length;
  const state = busy
    ? 'Running'
    : result?.verified
      ? 'Verified'
      : audit
        ? 'Audit complete'
        : 'Standby';
  const stageText: Record<string, string> = {
    patch: 'Applying remediation',
    boot: 'Preparing sandbox',
    checks: 'Running checks',
    regression: 'Verifying regression',
  };
  return (
    <>
      <header>
        <div className="topbar">
          <a className="brand" href="#console">
            <span className="brand-icon">
              <Layers3 size={23} />
            </span>
            Agent<span>Gate</span>
          </a>
          <div className="brand-divider" />
          <span className="brand-section">Security Console</span>
          <div className="local">
            <i /> Local workspace
          </div>
        </div>
      </header>
      <main id="console">
        <div className="crumb">
          <SquareTerminal size={14} /> Workspace <ChevronRight size={12} />{' '}
          <span>Audit console</span>
        </div>
        <div className="page-title">
          <div>
            <p className="eyebrow">
              <span className="eyeline" /> SECURITY OPERATIONS
            </p>
            <h1>Audit console</h1>
            <p className="intro">
              Inspect an MCP server, prove its boundaries, and verify the fix.
            </p>
          </div>
          <div className="flow-label">
            Before <ArrowRight /> Proof <ArrowRight /> After
          </div>
        </div>
        <section className="target card">
          <div className="section-bar">
            <h2>
              <SlidersHorizontal /> Audit target
            </h2>
          </div>
          <div className="source-tabs">
            {targets.map((t) => (
              <button
                key={t.id}
                disabled={!!busy}
                aria-pressed={kind === t.id}
                className={kind === t.id ? 'active' : ''}
                onClick={() => {
                  if (t.id !== kind) {
                    reset();
                    setKind(t.id);
                  }
                }}
              >
                <t.icon />
                {t.label}
              </button>
            ))}
          </div>
          <div className="target-body">
            <div className="target-copy">
              <div className="target-tag">
                <span className="tiny-dot" />
                {kind === 'demo'
                  ? 'PRECONFIGURED DEMO'
                  : kind === 'github'
                    ? 'PUBLIC REPOSITORY'
                    : 'MCP MANIFEST'}
              </div>
              <h3>
                {kind === 'demo'
                  ? 'notes-mcp Server'
                  : kind === 'github'
                    ? 'GitHub repository'
                    : 'MCP configuration'}
              </h3>
              {kind === 'demo' ? (
                <p>
                  A local Markdown notes server with intentional policy gaps.
                </p>
              ) : kind === 'github' ? (
                <label className="field">
                  Repository URL
                  <input
                    disabled={!!busy}
                    type="url"
                    placeholder="https://github.com/owner/repository"
                    value={url}
                    onChange={(e) => {
                      reset();
                      setUrl(e.target.value);
                    }}
                  />
                </label>
              ) : (
                <label className="field">
                  MCP config JSON
                  <input
                    disabled={!!busy}
                    type="file"
                    accept=".json,application/json"
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      reset();
                      setFile(undefined);
                      if (!f) return;
                      try {
                        if (f.size > 262144) throw Error();
                        const content = await f.text();
                        const obj = JSON.parse(content);
                        if (
                          !obj ||
                          typeof obj !== 'object' ||
                          Array.isArray(obj)
                        )
                          throw Error();
                        setFile({ name: f.name, content });
                      } catch {
                        setError('Choose a valid JSON object under 256 KiB.');
                      }
                    }}
                  />
                </label>
              )}
              <div className="tags">
                <span>
                  <Terminal /> {kind === 'demo' ? 'STDIO' : 'Static scan'}
                </span>
                <span>
                  <Shield /> OWASP Agentic Top 10
                </span>
              </div>
              <button className="primary" onClick={scan} disabled={!!busy}>
                {busy === 'scan' ? <LoaderCircle className="spin" /> : <Play />}{' '}
                {busy === 'scan'
                  ? 'Audit in progress'
                  : kind === 'demo' ? 'Run Sandboxed Security Audit' : 'Run Static Security Audit'}{' '}
                <ArrowRight />
              </button>
            </div>
            <Illustration />
          </div>
        </section>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="middle">
          <section className="card timeline">
            <div className="section-bar">
              <h2>
                <Workflow /> Execution timeline
              </h2>
              <span className="pill">
                <i />
                {state}
              </span>
            </div>
            <ol>
              {stages.map((s) => {
                const reached = events.includes(s.id);
                const status =
                  busy === 'scan' && stage === s.id
                    ? 'Running'
                    : audit &&
                        ['boot', 'checks'].includes(s.id) &&
                        audit.report.sandbox.status !== 'completed'
                      ? audit.report.sandbox.status
                      : reached
                        ? 'Complete'
                        : 'Queued';
                return (
                  <li
                    key={s.id}
                    className={status === 'Complete' ? 'complete' : ''}
                  >
                    <div className="stage-icon">
                      <s.icon />
                    </div>
                    <div>
                      <strong>{s.title}</strong>
                      <small>{s.desc}</small>
                    </div>
                    <span className="stage-status">
                      {status === 'Complete' ? (
                        <Check />
                      ) : status === 'Running' ? (
                        <LoaderCircle className="spin" />
                      ) : (
                        <Circle />
                      )}
                      {status}
                    </span>
                  </li>
                );
              })}
            </ol>
          </section>
          <aside className="card policy">
            <div className="section-bar">
              <h2>
                <ShieldCheck /> Sandbox policy
              </h2>
              <LockKeyhole size={15} />
            </div>
            <div className="policy-body">
              {[
                [Network, 'Network', 'Disabled'],
                [Layers3, 'Root filesystem', 'Read-only'],
                [LockKeyhole, 'Capabilities', 'All dropped'],
                [Cpu, 'Resources', '256 MiB / 0.5 CPU'],
              ].map(([Icon, label, value]) => {
                const I = Icon as typeof Cpu;
                return (
                  <div key={String(label)}>
                    <I />
                    <span>{String(label)}</span>
                    <code>{String(value)}</code>
                  </div>
                );
              })}
            </div>
            <footer>
              <Box size={15} /> Docker isolation profile
            </footer>
          </aside>
        </div>
        <section className="card evidence" id="evidence">
          <div className="section-bar">
            <h2>
              <ListChecks /> Audit evidence
            </h2>
            <span className="micro">
              {audit
                ? audit.report.target.sourceRevision.slice(0, 10)
                : 'AWAITING AUDIT'}
            </span>
          </div>
          {!audit ? (
            <div className="empty">
              <ScanLine />
              <div>
                <strong>No evidence yet</strong>
                <small>
                  Run an audit to inspect findings and boundary checks.
                </small>
              </div>
            </div>
          ) : (
            <>
              <div className="evidence-summary">
                <span>
                  <b>{audit.report.findings.length}</b> static findings
                </span>
                <span>
                  <b className={failures ? 'fail-count' : ''}>{failures}</b>{' '}
                  baseline failures
                </span>
                {after.length > 0 && (
                  <span>
                    <b className="pass-count">
                      {after.filter((c) => c.outcome === 'passed').length}/
                      {after.length}
                    </b>{' '}
                    checks passed after patch
                  </span>
                )}
              </div>
              <div className="actions">
                {kind !== 'demo' && audit.report.findings.length > 0 && (
                  <label>
                    Finding to remediate{' '}
                    <select
                      value={selected}
                      disabled={!!busy}
                      onChange={(e) => {
                        setSelected(e.target.value);
                        setResult(undefined);
                      }}
                    >
                      {audit.report.findings.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.title} · {f.location.file}:{f.location.line}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  className="primary"
                  disabled={
                    !!busy ||
                    !selected ||
                    (kind === 'demo' &&
                      audit.report.sandbox.status !== 'completed')
                  }
                  onClick={patch}
                >
                  <Zap />
                  {busy === 'patch'
                    ? (stageText[stage] ?? 'Verifying')
                    : 'Auto-Patch & Re-Verify in Docker'}
                </button>
                <button
                  className="secondary"
                  disabled={!result?.verified || !!busy}
                  onClick={() => result && downloadBundle(result)}
                >
                  <ArrowDownToLine /> Export Verified PR Bundle
                </button>
              </div>
              <div className="e-tabs">
                {(['checks', 'findings', 'patch'] as const).map((t) => (
                  <button
                    aria-pressed={tab === t}
                    key={t}
                    onClick={() => setTab(t)}
                  >
                    {t === 'checks'
                      ? 'Boundary checks'
                      : t === 'findings'
                        ? 'Static findings'
                        : 'Patch proof'}
                  </button>
                ))}
              </div>
              {tab === 'checks' && (
                <div className="records">
                  {!baseline.length && <p>{audit.report.sandbox.summary}</p>}
                  {baseline.map((c) => {
                    const a = after.find((x) => x.checkId === c.checkId);
                    return (
                      <details key={c.checkId}>
                        <summary>
                          <ChevronRight />
                          <strong>{c.checkId}</strong>
                          <Badge text={c.outcome} />
                          {a && (
                            <>
                              <ArrowRight />
                              <Badge text={a.outcome} />
                            </>
                          )}
                        </summary>
                        <p>{c.expected}</p>
                        <pre>
                          {JSON.stringify(
                            {
                              before: {
                                request: c.request,
                                response: c.response,
                              },
                              ...(a
                                ? {
                                    after: {
                                      request: a.request,
                                      response: a.response,
                                    },
                                  }
                                : {}),
                            },
                            null,
                            2,
                          )}
                        </pre>
                      </details>
                    );
                  })}
                </div>
              )}
              {tab === 'findings' && (
                <div className="records">
                  {!audit.report.findings.length && (
                    <p>No findings from the configured static rules.</p>
                  )}
                  {audit.report.findings.map((f) => (
                    <details key={f.id}>
                      <summary>
                        <ChevronRight />
                        <strong>{f.title}</strong>
                        <Badge text={f.severity} />
                        <code>{f.owaspAgenticId}</code>
                      </summary>
                      <p>{f.description}</p>
                      <code>
                        {f.location.file}:{f.location.line}
                      </code>
                      <pre>
                        {JSON.stringify(f.complianceTranscript, null, 2)}
                      </pre>
                    </details>
                  ))}
                </div>
              )}
              {tab === 'patch' &&
                (!result ? (
                  <p className="pad">
                    Run remediation to view the diff and regression test.
                  </p>
                ) : (
                  <div className="proof">
                    <h3>
                      {result.verified ? <CircleCheck /> : <Activity />}
                      {result.verified
                        ? 'Docker verification passed'
                        : 'Verification incomplete'}
                    </h3>
                    <p>
                      Regression: {result.patch.verification.before.status} →{' '}
                      {result.patch.verification.after.status}
                    </p>
                    <div className="code-pair">
                      <div>
                        <h4>
                          <GitBranch /> Unified diff
                        </h4>
                        <pre>
                          {result.patch.unifiedDiff.split('\n').map((l, i) => (
                            <span
                              className={
                                l.startsWith('+')
                                  ? 'add'
                                  : l.startsWith('-')
                                    ? 'del'
                                    : ''
                              }
                              key={i}
                            >
                              {l}
                              {'\n'}
                            </span>
                          ))}
                        </pre>
                      </div>
                      <div>
                        <h4>
                          <Code2 /> Regression test
                        </h4>
                        <pre>{result.patch.regressionTestFile.content}</pre>
                      </div>
                    </div>
                  </div>
                ))}
            </>
          )}
        </section>
        <div className="bottom">
          <span>
            <Boxes /> AgentGate
          </span>
          <span>Local security workspace</span>
        </div>
        <div className="sr-only" aria-live="polite">
          {busy ? stage : state}
        </div>
      </main>
    </>
  );
}
