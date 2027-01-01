import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { PrintWorkflowController, type LoadedDocMeta } from "../src/history.ts";
import type { DuplicateSummary } from "../src/types.ts";

const LIMIT = 5;

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const HASH_C = "c".repeat(64);

const DOCS: readonly LoadedDocMeta[] = [
  { sha256: HASH_A, name: "alpha.pdf", kind: "pdf", size: 1200, totalPages: 3 },
  { sha256: HASH_B, name: "beta.png", kind: "image", size: 3400, totalPages: 1 },
  { sha256: HASH_C, name: "gamma.pdf", kind: "pdf", size: 5600, totalPages: 2 },
];

type DocId = 0 | 1 | 2;

type Action =
  | { op: "load"; docId: DocId; name: string }
  | { op: "unload" }
  | { op: "printAttempt"; confirmed: boolean; outcome: "success" | "fail" }
  | { op: "cancelConfirm" }
  | { op: "testPrint" }
  | { op: "forgetHash"; sha256: string }
  | { op: "clearHistory" };

type DuplicateReply = {
  sha256: string;
  count: number;
  latestId: string;
};

type RecordView = {
  id: string;
  sha256: string;
  name: string;
};

type PrintRecordReply = {
  id: string;
  sha256: string;
  name: string;
  printedAt: number;
};

type Reply = {
  op: Action["op"];
  duplicate?: DuplicateReply | null;
  result?: "needs-confirm" | "blocked" | "proceed";
  reason?: string;
  outcome?: "success" | "fail";
  record?: PrintRecordReply;
};

type Snap = {
  loadedSha: string | null;
  loadedName: string | null;
  records: RecordView[];
  duplicate: DuplicateReply | null;
  pendingConfirm: DuplicateReply | null;
  inFlight: boolean;
};

type App = {
  controller: PrintWorkflowController;
  nextRecordId: number;
  nextPrintedAt: number;
};

type CounterKey =
  | "load"
  | "unload"
  | "printAttempt"
  | "needsConfirm"
  | "printSuccess"
  | "reprintSuccess"
  | "failedPrint"
  | "blockedPrint"
  | "cancelConfirm"
  | "testPrint"
  | "forgetHash"
  | "clearHistory"
  | "renamedDuplicate";

const COUNTER_KEYS: readonly CounterKey[] = [
  "load",
  "unload",
  "printAttempt",
  "needsConfirm",
  "printSuccess",
  "reprintSuccess",
  "failedPrint",
  "blockedPrint",
  "cancelConfirm",
  "testPrint",
  "forgetHash",
  "clearHistory",
  "renamedDuplicate",
];

type Counts = Record<CounterKey, number>;

type ModelRecord = RecordView;

type State = {
  loaded: { docId: DocId; sha256: string; name: string } | null;
  records: ModelRecord[];
  pendingConfirm: { sha256: string } | null;
  nextRecordId: number;
  counts: Counts;
};

function emptyCounts(): Counts {
  const counts = {} as Counts;
  for (const key of COUNTER_KEYS) counts[key] = 0;
  return counts;
}

function duplicateReply(summary: DuplicateSummary): DuplicateReply {
  return {
    sha256: summary.sha256.toLowerCase(),
    count: summary.count,
    latestId: summary.latest.id,
  };
}

function nullableDuplicateReply(summary: DuplicateSummary | null): DuplicateReply | null {
  return summary ? duplicateReply(summary) : null;
}

function summarizeModel(records: readonly ModelRecord[], sha256: string): DuplicateReply | null {
  const hash = sha256.toLowerCase();
  const matching = records.filter((record) => record.sha256.toLowerCase() === hash);
  if (matching.length === 0) return null;
  return {
    sha256: hash,
    count: matching.length,
    latestId: matching[0].id,
  };
}

function bump(s: State, key: CounterKey): void {
  s.counts[key] += 1;
}

const controllerHost = host<App, Action, Reply, Snap>({
  open: () => ({
    controller: new PrintWorkflowController({ records: [], limit: LIMIT }),
    nextRecordId: 1,
    nextPrintedAt: 1,
  }),
  act: (app, a): Reply => {
    switch (a.op) {
      case "load": {
        const doc = DOCS[a.docId];
        const duplicate = app.controller.loadDocument({ ...doc, name: a.name });
        return { op: "load", duplicate: nullableDuplicateReply(duplicate) };
      }
      case "unload": {
        app.controller.unloadDocument();
        return { op: "unload" };
      }
      case "printAttempt": {
        const result = app.controller.requestPrint([1], 1, "usb", a.confirmed);
        if (result.action === "blocked") {
          return { op: "printAttempt", result: "blocked", reason: result.reason };
        }
        if (result.action === "needs-confirm") {
          return {
            op: "printAttempt",
            result: "needs-confirm",
            duplicate: duplicateReply(result.duplicate),
          };
        }
        if (a.outcome === "fail") {
          app.controller.completePrintFailure();
          return { op: "printAttempt", result: "proceed", outcome: "fail" };
        }
        const loaded = app.controller.snapshot().loaded;
        if (!loaded) throw new Error("host: proceed without a loaded document");
        const record = app.controller.completePrintSuccess({
          id: `rec-${app.nextRecordId}`,
          sha256: loaded.sha256,
          name: loaded.name,
          kind: loaded.kind,
          size: loaded.size,
          pages: [1],
          copies: 1,
          transport: "usb",
          printedAt: app.nextPrintedAt,
          settings: { widthMm: 100, heightMm: 150, reg: "gap" },
        });
        app.nextRecordId += 1;
        app.nextPrintedAt += 1;
        return {
          op: "printAttempt",
          result: "proceed",
          outcome: "success",
          record: {
            id: record.id,
            sha256: record.sha256,
            name: record.name,
            printedAt: record.printedAt,
          },
        };
      }
      case "cancelConfirm": {
        app.controller.cancelConfirm();
        return { op: "cancelConfirm" };
      }
      case "testPrint": {
        app.controller.completeTestPrint();
        return { op: "testPrint" };
      }
      case "forgetHash": {
        app.controller.forgetHash(a.sha256);
        return { op: "forgetHash" };
      }
      case "clearHistory": {
        app.controller.clearHistory();
        return { op: "clearHistory" };
      }
    }
  },
  observe: (app): Snap => {
    const snap = app.controller.snapshot();
    return {
      loadedSha: snap.loaded?.sha256 ?? null,
      loadedName: snap.loaded?.name ?? null,
      records: snap.records.map((record) => ({
        id: record.id,
        sha256: record.sha256,
        name: record.name,
      })),
      duplicate: nullableDuplicateReply(snap.duplicate),
      pendingConfirm: nullableDuplicateReply(snap.pendingConfirm),
      inFlight: snap.inFlight,
    };
  },
});

export default test<Action, State, { controller: typeof controllerHost }>({
  id: "jadens-print-history",
  description:
    "Print workflow history, duplicate confirmation, failed prints, test prints and eviction",
  maxSteps: 30,
  hosts: { controller: controllerHost },
  state: () => ({
    loaded: null,
    records: [],
    pendingConfirm: null,
    nextRecordId: 1,
    counts: emptyCounts(),
  }),
  choices(): Choice<Action>[] {
    return [
      choice<Action>({ op: "load", docId: 0, name: "alpha.pdf" }, 2),
      choice<Action>({ op: "load", docId: 0, name: "alpha-renamed.pdf" }, 2),
      choice<Action>({ op: "load", docId: 1, name: "beta.png" }, 2),
      choice<Action>({ op: "load", docId: 1, name: "beta-copy.png" }, 2),
      choice<Action>({ op: "load", docId: 2, name: "gamma.pdf" }, 2),
      choice<Action>({ op: "load", docId: 2, name: "gamma-renamed.pdf" }, 2),
      choice<Action>({ op: "unload" }),
      choice<Action>({ op: "printAttempt", confirmed: false, outcome: "success" }, 3),
      choice<Action>({ op: "printAttempt", confirmed: true, outcome: "success" }, 2),
      choice<Action>({ op: "printAttempt", confirmed: false, outcome: "fail" }, 2),
      choice<Action>({ op: "printAttempt", confirmed: true, outcome: "fail" }),
      choice<Action>({ op: "cancelConfirm" }),
      choice<Action>({ op: "testPrint" }),
      choice<Action>({ op: "forgetHash", sha256: HASH_A }),
      choice<Action>({ op: "forgetHash", sha256: HASH_B }),
      choice<Action>({ op: "forgetHash", sha256: HASH_C }),
      choice<Action>({ op: "clearHistory" }),
    ];
  },
  act(w, action) {
    w.hosts.controller.send(action);
  },
  reply(w, sent, reply) {
    const a = sent.action as Action;
    const r = reply as Reply;
    const s = w.state;
    expect(r.op, "reply-op").toEqual(a.op);

    switch (a.op) {
      case "load": {
        const doc = DOCS[a.docId];
        const expectedDuplicate = summarizeModel(s.records, doc.sha256);
        expect(r.duplicate ?? null, "load-duplicate-detection").toEqual(expectedDuplicate);
        if (expectedDuplicate !== null && a.name !== doc.name) {
          bump(s, "renamedDuplicate");
        }
        s.loaded = { docId: a.docId, sha256: doc.sha256, name: a.name };
        s.pendingConfirm = null;
        bump(s, "load");
        break;
      }
      case "unload": {
        s.loaded = null;
        s.pendingConfirm = null;
        bump(s, "unload");
        break;
      }
      case "cancelConfirm": {
        s.pendingConfirm = null;
        bump(s, "cancelConfirm");
        break;
      }
      case "testPrint": {
        bump(s, "testPrint");
        break;
      }
      case "forgetHash": {
        const hash = a.sha256.toLowerCase();
        s.records = s.records.filter((record) => record.sha256.toLowerCase() !== hash);
        if (s.pendingConfirm && s.pendingConfirm.sha256.toLowerCase() === hash) {
          s.pendingConfirm = null;
        }
        bump(s, "forgetHash");
        break;
      }
      case "clearHistory": {
        s.records = [];
        s.pendingConfirm = null;
        bump(s, "clearHistory");
        break;
      }
      case "printAttempt": {
        bump(s, "printAttempt");
        if (s.loaded === null) {
          expect(r.result, "blocked-without-document").toEqual("blocked");
          expect(r.reason, "blocked-reason").toEqual("No document loaded");
          bump(s, "blockedPrint");
          break;
        }

        const loaded = s.loaded;
        const existing = summarizeModel(s.records, loaded.sha256);
        if (existing !== null && !a.confirmed) {
          expect(r.result, "duplicate-requires-confirmation").toEqual("needs-confirm");
          expect(r.duplicate ?? null, "needs-confirm-duplicate-summary").toEqual(existing);
          s.pendingConfirm = { sha256: loaded.sha256.toLowerCase() };
          bump(s, "needsConfirm");
          break;
        }

        expect(r.result, "print-proceeds").toEqual("proceed");
        expect(r.outcome ?? null, "print-outcome").toEqual(a.outcome);
        if (a.outcome === "fail") {
          assert(r.record === undefined, "failed-print-has-no-record");
          s.pendingConfirm = null;
          bump(s, "failedPrint");
          break;
        }

        const record = r.record;
        assert(record !== undefined, "successful-print-returns-record");
        const expectedId = `rec-${s.nextRecordId}`;
        expect(record.id, "successful-print-id").toEqual(expectedId);
        expect(record.sha256, "successful-print-hash").toEqual(loaded.sha256);
        expect(record.name, "successful-print-name").toEqual(loaded.name);
        s.records = [
          { id: record.id, sha256: record.sha256, name: record.name },
          ...s.records,
        ].slice(0, LIMIT);
        s.nextRecordId += 1;
        s.pendingConfirm = null;
        if (existing !== null) bump(s, "reprintSuccess");
        else bump(s, "printSuccess");
        break;
      }
    }
  },
  check(w) {
    const s = w.state;
    const snap = w.snapshots.controller;
    const modelRecords: RecordView[] = s.records.map((record) => ({
      id: record.id,
      sha256: record.sha256,
      name: record.name,
    }));

    expect(snap.records, "records-match-model").toEqual(modelRecords);
    assert(
      snap.records.length <= LIMIT,
      "history-limit-not-exceeded",
      `history has ${snap.records.length} records, limit is ${LIMIT}`,
    );
    expect(snap.loadedSha, "loaded-hash-matches-model").toEqual(s.loaded?.sha256 ?? null);
    expect(snap.loadedName, "loaded-name-matches-model").toEqual(s.loaded?.name ?? null);

    const expectedDuplicate = s.loaded ? summarizeModel(s.records, s.loaded.sha256) : null;
    expect(snap.duplicate, "duplicate-summary-matches-model").toEqual(expectedDuplicate);

    const expectedPending = s.pendingConfirm
      ? summarizeModel(s.records, s.pendingConfirm.sha256)
      : null;
    expect(snap.pendingConfirm, "pending-confirm-matches-model").toEqual(expectedPending);
    if (s.pendingConfirm) {
      assert(
        s.loaded !== null && s.loaded.sha256 === s.pendingConfirm.sha256,
        "pending-confirm-targets-loaded-document",
      );
      assert(expectedPending !== null, "pending-confirm-has-duplicate-record");
    }
    assert(!snap.inFlight, "no-print-left-in-flight");

    for (const key of COUNTER_KEYS) {
      if (s.counts[key] > 0) w.collect(`action:${key}`);
    }
  },
});
