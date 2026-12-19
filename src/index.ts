export { defineContract, INVARIANT_TO_VIOLATIONS, VIOLATION_TO_INVARIANT } from "./types.ts";
export {
  parseContractBoundary,
  formatCompactContract,
  formatCompactContract as generateCompactContext,
} from "./contract.ts";
export { compileSourceFiles, emitContractCss, transformSource } from "./compiler.ts";
export type { CssParityDiff, CssParityOptions, CssParityReport } from "./parity.ts";
export { auditContractMatrix, runDoctor } from "./doctor.ts";
export { generateContractDts, generateContractDts as generateContractTypes } from "./typegen.ts";
export { generateContractJsonSchema } from "./schema.ts";
export {
  KIKU_PRESETS,
  KIKU_PRESETS as CONTRACT_PRESETS,
  scaffoldProject,
  scaffoldProject as initProject,
} from "./presets.ts";
export { createStaticCheckSession, runStaticCheck } from "./static-check.ts";
export { generateAuditReportHtml } from "./report-html.ts";
export {
  formatStaticPretty,
  formatStaticSarif,
  formatOraclePretty,
  formatOracleSarif,
  formatMultiRoutePretty,
  formatMultiRouteSarif,
} from "./formatters.ts";
export { handleMcpRequest, startMcpStdioServer } from "./mcp.ts";
export {
  evaluateAgentHook,
  validateLoopbackHarnessUrl,
  writeHarnessFiles,
} from "./harness.ts";
export type {
  EvaluateAgentHookOptions,
  HarnessClient,
  HarnessTarget,
  HookEvaluationResult,
  HookEvent,
  WriteHarnessResult,
} from "./harness.ts";
export { KIKU_VERSION, KIKU_PACKAGE_NAME } from "./version.ts";
export {
  computeOfpReproHash, createOfpCapsule, createOfpPackageCapsule, parseOfpCapsule, serializeOfpCapsule, validateOfpRecipe,
} from "./ofp.ts";
export type {
  OfpBehaviorPreset, OfpCapsuleV1, OfpEnvironment, OfpExpectation, OfpKnownCell, OfpNode, OfpOutcome, OfpPackageCapsuleV1,
  OfpPackageTarget, OfpPackResult, OfpPresetCapsuleV1, OfpRecipe, OfpRegistryAgreement, OfpStep, OfpValidationIssue,
} from "./ofp.ts";

export type {
  AestheticsContract,
  AntiHackBaseline,
  CanonicalState,
  CompileBackend,
  CompiledContract,
  CompoundVariantRule,
  ContractInput,
  DomAdapterKind,
  EmitCssResult,
  InteractionRole,
  InteractionSpec,
  InteractiveTargetEntry,
  InvariantId,
  KikuManifest,
  KikuOracleReport,
  LayerContract,
  MotionContract,
  MotionSpec,
  MultiRouteVerifyEntry,
  MultiRouteVerifyReport,
  NativeTheme,
  NormalizedColor,
  OracleViolation,
  ReplacementHint,
  RgbaColor,
  RoleRecipe,
  RootCauseGroup,
  SafeAnimProp,
  SlotContract,
  StaticCheckResult,
  StaticDiagnostic,
  StaticDiagnosticCode,
  ThemeSwitchStrategy,
  TransformResult,
  UnknownContrastEntry,
  ViolationCode,
  VisualContract,
} from "./types.ts";
export type { BoundarySources } from "./contract.ts";
export type { SourceCompilation } from "./compiler.ts";
export type { ContractMatrixAudit, DoctorReport, RoleContrastFailure } from "./doctor.ts";
export type { KikuPresetBundle, KikuPresetName, ScaffoldResult } from "./presets.ts";
export type { StaticCheckOptions } from "./static-check.ts";
export type { AuditReportHtmlInput, AuditReportHtmlResult } from "./report-html.ts";
export type { OutputFormat } from "./formatters.ts";
export type { McpRequest, McpResponse } from "./mcp.ts";
