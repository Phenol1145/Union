import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

test('Lean keeps variants distinct, shares one problem across sites and isolates practice records', t => {
  const cwd = new URL('../', import.meta.url);
  const toolchain = readFileSync(new URL('lean-toolchain', cwd), 'utf8').trim();
  const out = mkdtempSync(join(tmpdir(), 'union-problems-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  mkdirSync(join(out, 'Union'));
  const lean = (...args: string[]) => {
    const result = spawnSync('lean', ['-j1', '-DwarningAsError=true', ...args], {
      cwd, env: { ...process.env, ELAN_TOOLCHAIN: toolchain, ELAN_NO_NET: '1', LEAN_PATH: out },
      encoding: 'utf8', timeout: 30000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stdout + result.stderr);
  };
  const fixture = join(out, 'Example.lean');
  writeFileSync(fixture, String.raw`
import Union.AlgorithmProblem
open Union.Algorithms

def topic : Topic := ⟨⟨"t"⟩, "parity"⟩
def original : AlgorithmProblem :=
  { id := ⟨"p"⟩, title := "Pair", topicIds := [topic.id] }
def variant : AlgorithmProblem :=
  { original with id := ⟨"v"⟩, variantOf := some original.id, constraints := ["positive"] }
def first : Listing :=
  { id := ⟨"cf"⟩, site := .codeforces, externalId := "4A", problemId := original.id,
    url := "https://example.invalid/cf", difficulty := some (.rating ⟨800, by decide⟩) }
def second : Listing :=
  { first with
    id := ⟨"lg"⟩, site := .luogu, externalId := "CF4A"
    url := "https://example.invalid/lg", difficulty := some (.label "example") }
def modified : Listing :=
  { first with id := ⟨"another"⟩, externalId := "4B", problemId := variant.id }
def done : Progress :=
  { accountId := ⟨"alice"⟩, listingId := first.id, state := .accepted, review := true }
def pending : Progress :=
  { done with accountId := ⟨"bob"⟩, state := .unattempted, review := false }
def emptyIndex : ProgressIndex := fun _ _ => none
def updated := record (record emptyIndex pending) done

example : problemIds [first, modified, second, first] = [original.id, variant.id] := by decide
example : updated done.accountId first.id = some done := by decide
example : updated pending.accountId first.id = some pending := by decide
example : updated done.accountId second.id = none := by decide
example : updated pending.accountId second.id = none := by decide
example : ListingId := by
  fail_if_success exact original.id
  fail_if_success exact topic.id
  exact first.id
example : Difficulty := by
  fail_if_success exact .rating ⟨9007199254740992, by decide⟩
  exact .rating ⟨9007199254740991, by decide⟩
`);
  lean('-o', join(out, 'Union', 'AlgorithmProblem.olean'), 'Union/AlgorithmProblem.lean');
  lean(fixture);
});
