// Builds the daily report for Michael from what is actually saved. No AI call here, so the numbers can't be invented.
// Pure functions only (no imports) so they can be unit-tested.

export type RClient = { id: string; name: string; needs_michael: boolean; michael_reason: string };
export type RAnalysis = {
  summary: string;
  tags: string[];
  urgency: string;
  internal_report: string;
  needs_michael: boolean;
  michael_reason: string;
  reply_needed?: boolean;
};
export type RMessage = {
  client_id: string;
  direction: "incoming" | "outgoing";
  sender?: "erika" | "michael";
  body?: string;
  created_at: number; // when it was pasted / saved (ms)
  sent_at: number; // when the client originally sent it (ms)
  analysis: RAnalysis | null;
};

export type ReportCounts = { clients: number; sent: number; pending: number; michael: number; unanalysed: number };
export type BuiltReport = { body: string; counts: ReportCounts };

const RANK: Record<string, number> = { URGENT: 0, "MEDIUM PRIORITY": 1, "NOT URGENT": 2 };

// Older analyses sometimes wrote the note to Erika ("You need to let Michael know...") instead of briefing Michael.
// The report goes straight to Michael, so such a note is replaced by the plain summary.
const talksToErika = (t: string) => /\bmichael\b/i.test(t) || /^you\s+(need|should|must|have to|can|will)\b/i.test(t.trim()) || /\b(pass (this|it|that) on|let (him|michael) know|please tell)\b/i.test(t);

/** Last resort when a stored report line names Michael: speak to him directly instead. */
const toYou = (t: string) =>
  t.replace(/\bMichael['’]s\b/g, "your").replace(/\bMichael\b/g, "you").replace(/\bfor (his|your) (support|help|guidance|time|kindness|words|response|reply)\b/gi, "for your $2").replace(/\bhis (support|help|guidance|time|kindness|words|response|reply|blessing|message|remarks)\b/gi, "your $1");
const lineFor = (a: RAnalysis) => (a.internal_report && !talksToErika(a.internal_report) ? a.internal_report : toYou(a.summary));

/** True when Erika's reply tells the client that Michael will personally answer or see it. */
export const promisesMichael = (t: string) => /\bmichael\b[^.!?]*\b(respond|reply|get back|back to you|personally|will see|sees this)\b/i.test(t);

export function buildReport(args: {
  prettyDate: string;
  periodStart: number;
  periodEnd: number;
  clients: RClient[];
  messages: RMessage[];
  quiet?: { since: string; clients: { name: string; lastHeard: string }[] };
  /** When given, the report covers exactly these chats (the ones marked unread) instead of messages saved in the period. */
  unreadIds?: string[];
}): BuiltReport {
  // The report is only for clients who need Michael to respond personally. Erika may have replied to them too.
  const entries: { name: string; rank: number; text: string }[] = [];
  let sent = 0;
  let pending = 0;
  let unanalysed = 0;
  const fyi: string[] = [];

  const byUnread = !!args.unreadIds;
  const unread = new Set(args.unreadIds || []);
  for (const c of args.clients) {
    if (byUnread && !unread.has(c.id)) continue;
    const mine = args.messages.filter((m) => m.client_id === c.id);
    const fresh = byUnread
      ? mine.filter((m) => m.direction === "incoming")
      : mine.filter((m) => m.direction === "incoming" && m.created_at >= args.periodStart && m.created_at < args.periodEnd);
    if (fresh.length === 0) continue;
    // By unread chat we compare real send times, because history imported together shares one saved time.
    const at = (m: RMessage) => (byUnread ? m.sent_at : m.created_at);
    const newest = Math.max(...fresh.map(at));
    // Michael has already written back to this client on Telegram: there is nothing to tell him, and nothing to analyse.
    if (mine.some((m) => m.direction === "outgoing" && m.sender === "michael" && at(m) > newest)) continue;
    const withAnalysis = [...fresh].filter((m) => m.analysis).sort((x, y) => at(y) - at(x))[0];
    const a = withAnalysis?.analysis || null;
    if (!a) {
      unanalysed++;
      continue;
    }
    // If Erika already told the client that Michael will answer personally, he owes them a response.
    const promised = mine.some((m) => m.direction === "outgoing" && m.sender !== "michael" && at(m) > newest && promisesMichael(m.body || ""));
    const needs = a.needs_michael || c.needs_michael || promised;
    if (!needs) {
      // Chats that only need admin help are Erika's to answer, so they never go in Michael's report.
      // What's left is a client who wrote in and needs no response from anyone (a thank-you, say): one line so it isn't invisible.
      const answeredAfter = mine.some((m) => m.direction === "outgoing" && at(m) > newest);
      if (!answeredAfter && a.reply_needed === false) fyi.push(`- ${c.name}: ${lineFor(a)}`);
      continue;
    }
    const replied = mine.some((m) => m.direction === "outgoing" && m.sender !== "michael" && at(m) > newest);
    if (replied) sent++;
    else pending++;
    const first = c.name.split(/\s+/)[0];
    const tags = a.tags.length ? a.tags.join(" – ") : "CLIENT UPDATE";
    const reason = a.michael_reason || c.michael_reason || (promised ? `I told ${first} you would respond personally` : "Needs your personal response");
    entries.push({
      name: c.name,
      rank: RANK[a.urgency] ?? 1,
      text:
        `${c.name.toUpperCase()} – ${tags} – ${a.urgency}\n${lineFor(a)}\n` +
        `Waiting for you: ${reason}.\n` +
        (replied ? `I've replied to ${first}. They're waiting for you to reach out personally.` : `I haven't replied to ${first} yet. They're waiting for you to reach out personally.`),
    });
  }

  entries.sort((x, y) => x.rank - y.rank || x.name.localeCompare(y.name));
  const n = entries.length;

  const lines: string[] = [`Hi Michael, here's the update for ${args.prettyDate}.`];
  lines.push(n === 0 ? "No one needs your personal response today." : `${n} client${n === 1 ? " needs" : "s need"} your personal response.`);
  if (n > 0) lines.push("", entries.map((e) => e.text).join("\n\n"));
  if (fyi.length > 0) lines.push("", "Also messaged, no response needed from you:", ...fyi);
  if (args.quiet && args.quiet.clients.length > 0) {
    lines.push("", `Quiet clients (active clients we haven't heard from since ${args.quiet.since}):`);
    args.quiet.clients.forEach((q) => lines.push(`- ${q.name} (last message ${q.lastHeard})`));
  }

  return { body: lines.join("\n"), counts: { clients: n, sent, pending, michael: n, unanalysed } };
}

/** True if saved messages or replies have changed since a sent report was produced. */
export function reportChanged(saved: { client_count: number; replies_sent: number; replies_pending: number; michael_count: number; sent_at: string | null }, now: ReportCounts, newestPasteMs: number): boolean {
  if (saved.client_count !== now.clients || saved.replies_sent !== now.sent || saved.replies_pending !== now.pending || saved.michael_count !== now.michael) return true;
  return !!saved.sent_at && newestPasteMs > new Date(saved.sent_at).getTime();
}
