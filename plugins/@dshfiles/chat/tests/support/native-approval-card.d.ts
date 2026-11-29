import type { ReactNode } from 'react'

/** The props the native `ApprovalCard` (dsh-client-ui-approval 0.2.2-rc.2, `src/client/ApprovalCard.tsx`) reads in these tests. */
export interface ApprovalCardProps {
  readonly requestKey: string
  readonly title: string
  readonly canAnswer: () => boolean
  readonly onAllow: () => Promise<void>
  readonly onReject: () => Promise<void>
  readonly t: (key: string) => string
  readonly renderSlot: () => null
}

export declare const ApprovalCard: (props: ApprovalCardProps) => ReactNode
