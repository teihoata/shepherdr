// An agent that asks for a secret in plain words gets "Give it securely" under its message (core/secrets.js
// askedSecrets), and saving it tells that agent by name though it has no ask label. A fake hub; hc and
// shepherdr-secret are never run for a real secret.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedSecrets } from "../core/secrets.js";
import { Compat } from "./compat.ts";

const hits: [string, string[]][] = [
  ["Please paste your STRIPE_API_KEY here so I can continue.", ["STRIPE_API_KEY"]],
  ["To deploy I need a `CLOUDFLARE_API_TOKEN` with edit access.", ["CLOUDFLARE_API_TOKEN"]],
  ["Could you share the OPENAI_API_KEY?", ["OPENAI_API_KEY"]],
  ["I'll need your database password. Set it as DATABASE_PASSWORD.", ["DATABASE_PASSWORD"]],
  ["I need two things:\n- **GITHUB_TOKEN**\n- AWS_SECRET_ACCESS_KEY\n\nThen I'll run it.", ["GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY"]],
  ["The tests need a key. Can you add SENDGRID_API_KEY to the space?", ["SENDGRID_API_KEY"]],
  ["Please paste your Stripe API key (STRIPE_API_KEY).", ["STRIPE_API_KEY"]],
  ["Please send me your STRIPE_API_KEY and GITHUB_TOKEN.", ["STRIPE_API_KEY", "GITHUB_TOKEN"]],
  ["What is your SLACK_CLIENT_SECRET?", ["SLACK_CLIENT_SECRET"]],
  ["Do you have an NPM_TOKEN I can use?", ["NPM_TOKEN"]],
];
const misses = [
  "The client reads `STRIPE_API_KEY` from the environment.",
  "I added OPENAI_API_KEY to .env.example and documented it.",
  "Here is the setup:\n```\n# please set your STRIPE_API_KEY\nexport STRIPE_API_KEY=...\n```",
  "> Please paste your GITHUB_TOKEN\nThat line is from the old README.",
  "You don't need to send me the OPENAI_API_KEY, it is already kept.",
  "I need to rename API_TOKEN to AUTH_TOKEN in the config.",
  "Please add a PRIMARY_KEY to the table, and set CACHE_KEY per user.",
  "Can you set MAX_TOKENS higher?",
  "Please set NEXT_PUBLIC_API_KEY and TOKEN_URL.",
  "I need your API key to carry on.",
  "I need your OK on these:\n- rename STRIPE_API_KEY\n- drop GITHUB_TOKEN",
  "Do you have a preference between STRIPE_API_KEY and STRIPE_SECRET_KEY?",
  "Please add STRIPE_API_KEY to .env.example.",
  "I need process.env.STRIPE_API_KEY read lazily.",
  "To run it yourself, you'll need to set STRIPE_API_KEY in .env.",
  "An example:\n\n    # please set your STRIPE_API_KEY",
  "Please add the README section.\n\nLater, unrelated.\n\nThe code checks GITHUB_TOKEN.",
];

test("a neighbouring sentence that only mentions another name gets no button", () => {
  expect(askedSecrets("Please set STRIPE_API_KEY. The code also reads GITHUB_TOKEN from CI.")).toEqual(["STRIPE_API_KEY"]);
});

test("asks for a named secret are caught", () => {
  for (const [text, names] of hits) expect([text, askedSecrets(text)]).toEqual([text, names]);
});

test("code, docs, mentions and look-alikes are left alone", () => {
  for (const text of misses) expect([text, askedSecrets(text)]).toEqual([text, []]);
});

const offersFor = (items: any[], open: { address: string; name: string }[] = []) => {
  const compat: any = Object.create(Compat.prototype);
  compat.secrets = { asks: () => open };
  compat.terminalsOf = () => ({ labels: { "shepherdr.space": "sp1" } });
  const messages = items.filter((x) => x.kind === "agent").map((x) => ({ id: x.id, who: "agent", text: x.text }) as any);
  compat.offerSecrets(messages, items, "t1");
  return messages.map((m) => m.secretOffers ?? null);
};
const ask = (id: string) => ({ id, kind: "agent", text: "Please paste your STRIPE_API_KEY." });

test("the button goes under the latest ask, for this space", () => {
  expect(offersFor([ask("a"), ask("b")])).toEqual([null, [{ id: "secret-offer:t1:STRIPE_API_KEY", name: "STRIPE_API_KEY", level: "p::sp1" }]]);
});

test("no button once kept or declined, or while a masked card for it is open", () => {
  for (const word of ["Kept", "Declined"])
    expect(offersFor([ask("a"), { id: "u", kind: "user", from: "person", text: `${word}: STRIPE_API_KEY (for this space).` }])).toEqual([null]);
  expect(offersFor([ask("a")], [{ address: "t1", name: "STRIPE_API_KEY" }])).toEqual([null]);
});

/** a scratch vault: no record of another machine keeping the secrets (CORE), and an hc that refuses: never forwarded to a
 *  real vault */
async function scratchVault() {
  const dir = mkdtempSync(join(tmpdir(), "plain-secrets-"));
  writeFileSync(join(dir, "hc"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const env = { SHEPHERDR_HOME: dir, SHEPHERDR_SECRET_VAULT: join(dir, "vault.json"), SHEPHERDR_SECRET_CORE: dir, PATH: `${dir}:${process.env.PATH}` };
  const was = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const { Secrets } = await import("./secrets.ts");
  const sent: string[] = [];
  const s = new Secrets({ terminals: new Map(), async send(a: string, t: string) { sent.push(`${a}: ${t}`); } } as any, () => ({ count: 0, remote: false }), null);
  const close = () => {
    for (const [k, v] of was) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  };
  return { env, s, sent, close };
}

test("saving from the button tells the agent by name, though it has no ask label", async () => {
  const { env, s, sent, close } = await scratchVault();
  try {
    await s.keep("all", "STRIPE_API_KEY", "sk-test-not-a-real-key", { address: "t1", tell: true });
    expect(sent.length).toBe(1);
    expect(sent[0]).toStartWith('t1: <hc from="person" secret="STRIPE_API_KEY">Kept: STRIPE_API_KEY (for Everywhere).');
    expect(sent[0]).not.toContain("sk-test");
    expect(readFileSync(env.SHEPHERDR_SECRET_VAULT, "utf8")).toContain("STRIPE_API_KEY");
  } finally {
    close();
  }
});

test("a secret given from the chat box with no running agent is kept, and nobody is told", async () => {
  const { env, s, sent, close } = await scratchVault();
  try {
    await s.keep("all", "STRIPE_API_KEY", "sk-test-not-a-real-key", { address: "", tell: true });
    expect(sent).toEqual([]);
    expect(readFileSync(env.SHEPHERDR_SECRET_VAULT, "utf8")).toContain("STRIPE_API_KEY");
  } finally {
    close();
  }
});
