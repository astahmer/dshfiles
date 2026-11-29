// The native approval card, re-exported from its source by a static specifier so Vitest resolves and transforms it
// (a runtime-only `import(variable)` bypassed that transform). The sibling .d.ts types it: the source repeats the slot
// augmentation the package's lib types already declare, so letting tsc read it fails with TS2717.
export { ApprovalCard } from '@deepseek-ai/dsh-client-ui-approval/src/client/ApprovalCard.tsx'
