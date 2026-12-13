import { expect, test } from "bun:test";
import { checkPublishedEvidence } from "../scripts/published-evidence.mjs";

function evidence(mutate = () => {}) {
  const version = "0.1.9";
  const commit = "1".repeat(40);
  const bytes = Buffer.alloc(64, 42);
  const repository = "https://github.com/sakimyto/kiku";
  const ref = "refs/tags/v0.1.9";
  const predicateType = "https://slsa.dev/provenance/v1";
  const workflow = { repository, ref, path: ".github/workflows/release.yml" };
  const source = { uri: `git+${repository}@${ref}`, digest: { gitCommit: commit } };
  const subject = { name: "pkg:npm/%40sakimyto/kiku@0.1.9", digest: { sha512: bytes.toString("hex") } };
  const installed = {
    version, resolved: "https://registry.npmjs.org/@sakimyto/kiku/-/kiku-0.1.9.tgz",
    integrity: "sha512-" + bytes.toString("base64"),
  };
  const verified = {
    name: "@sakimyto/kiku", version, location: "node_modules/@sakimyto/kiku",
    registry: "https://registry.npmjs.org/", attestationBundles: [],
  };
  const audit = { invalid: [], missing: [], verified: [verified] };
  mutate({ workflow, source, subject, installed, verified, audit });
  const statement = {
    predicateType, subject: [subject],
    predicate: { buildDefinition: { externalParameters: { workflow }, resolvedDependencies: [source] } },
  };
  const payload = Buffer.from(JSON.stringify(statement)).toString("base64");
  verified.attestationBundles.push({ predicateType, bundle: { dsseEnvelope: { payload } } });
  return { audit, installed, version, commit };
}

test("release evidence binds the installed tarball to the trusted tag and workflow", () => {
  expect(() => checkPublishedEvidence(evidence())).not.toThrow();
  for (const change of [
    x => { x.installed.version = "0.1.8"; },
    x => { x.installed.resolved = "https://example.invalid/other.tgz"; },
    x => { x.subject.digest.sha512 = "0".repeat(128); },
    x => { x.subject.name = "pkg:npm/other@0.1.9"; },
    x => { x.workflow.repository += "-fork"; },
    x => { x.workflow.path = ".github/workflows/test.yml"; },
    x => { x.workflow.ref = "refs/heads/main"; },
    x => { x.source.uri += "-fork"; },
    x => { x.source.digest.gitCommit = "2".repeat(40); },
    x => { x.verified.registry = "https://example.invalid/"; },
    x => { x.audit.verified = []; },
    x => { x.audit.invalid.push({}); },
    x => { x.audit.missing.push({}); },
  ]) expect(() => checkPublishedEvidence(evidence(change))).toThrow();
  const missing = evidence();
  missing.audit.verified[0].attestationBundles = [];
  expect(() => checkPublishedEvidence(missing)).toThrow();
});
