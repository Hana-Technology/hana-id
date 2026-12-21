// Types of docs-records.mjs (plain Node so the commands run before `pnpm install`), for the tests and gen-docs.
export const VERIFIED_DIR: string;
export const VERIFIED_HISTORY_DIR: string;
export const DECISIONS_DIR: string;
export const DECISIONS_POINTER_DOC: string;
export const POINTER: string;
export const PARTNER_POINTER: string;
export const RELEASED_SDK_VERSION: string;
export function integrationPointer(sdkVersion: string): string;
export const POINTER_DOCS: readonly string[];
export const PARTNER_DOCS: readonly string[];
export function expectedHead(doc: string, sdkVersion: string): string | null;
export function historyPath(doc: string): string;
export function branchSlug(branch: string): string;
export const NOTE_NAME: RegExp;
export const ENTRY_MAX: number;
export const OLD_LINE: RegExp;

export interface NoteEntry {
  doc: string;
  text: string;
}
export interface Note {
  file: string;
  date: string;
  branch: string;
  entries: NoteEntry[];
}
export type Parsed<T> = ({ ok: true } & T) | { ok: false; problems: string[] };
export function parseVerifiedNote(name: string, text: string, docExists?: (doc: string) => boolean): Parsed<{ note: Note }>;
export function renderVerifiedNote(note: { date: string; branch: string; entries: NoteEntry[] }): string;
export function verifiedNoteFiles(root: string): string[];
export function readVerifiedNotes(root: string): { notes: Note[]; problems: string[] };
export function entriesFor(notes: Note[], doc: string): { date: string; branch: string; file: string; text: string }[];
export function lastVerifiedDate(notes: Note[], doc: string): string | null;
export function historyEntries(text: string): string[];
export function lastVerifiedRegion(doc: string, text: string): { start: number; end: number } | null;
export function splitEntries(text: string): string[];
export function headProblems(doc: string, text: string, expected: string): string[];

export const DECISION_HEADING: RegExp;
export const DECISION_FILE: RegExp;
export const LINK_LINE: RegExp;
export const DECISION_REF: RegExp;
export function compareIds(a: string, b: string): number;
export function decisionSlug(title: string): string;
export function decisionFileName(id: string, title: string): string;

export type LogSegment =
  | { kind: 'decision'; id: string; num: number; suffix: string; title: string; text: string }
  | { kind: 'section'; heading: string; text: string };
export function parseDecisionLog(text: string): { preamble: string; segments: LogSegment[] };

export interface Link {
  kind: 'Amends' | 'Superseded by';
  text: string;
  ids: string[];
}
export interface Decision {
  file: string;
  id: string;
  num: number;
  suffix: string;
  title: string;
  body: string;
  links: Link[];
}
export function parseDecisionFile(name: string, text: string): Parsed<{ decision: Decision }>;
export function renderDecisionFile(body: string, links?: { kind: string; text: string }[]): string;
export function decisionFiles(root: string): string[];
export function readDecisions(root: string): { decisions: Decision[]; problems: string[] };

export const LAYOUT_PATH: string;
export const LAYOUT_START: string;
export function parseLayout(text: string): ({ kind: 'decision'; id: string } | { kind: 'section'; text: string })[];
export function rebuildDecisionLog(layoutText: string, bodies: Map<string, string>): string;
export function tableRowLinks(row: string, known: Set<string>): { old: string[]; amending: string[]; supersededBy: string };
export function decisionRefs(text: string): string[];
export function decisionLinks(decisions: Decision[]): Map<string, { amends: string[]; amendedBy: string[]; supersededBy: string[] }>;

export function scannedRefs(root: string): string[];
export function numbersOnRefs(root: string, refs?: string[]): Set<number>;
export function numbersInTree(root: string): Set<number>;
export function nextDecisionNumber(...sets: Iterable<number>[]): number;
