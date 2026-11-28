import { DshxPlugin } from '@dshfiles/dshx/effect'
import { HostApis } from '@dshfiles/dshx/effect/host-apis'
import { StorageDomain } from '@dshfiles/dshx/effect/storage-domain'
import { NodeFileSystem, NodePath } from '@effect/platform-node'
import { Layer } from 'effect'
import { AgentDirectory, NativeQuestions, QuestionFactsLive } from './agent-host-promise.js'
import { ChildQuestionAttention } from './attention-provider.js'
import { DeferredQuestionFiles } from './deferred-question-files.js'
import { MarkdownDocuments } from './markdown-documents.js'
import { NativeQuestionAttention } from './native-question-attention.js'
import { OpenFormAnswers, openFormAnswerer } from './open-form-answers.js'
import { ParentFeedback } from './parent-feedback.js'
import { ParentQuestions } from './parent-questions.js'
import { QuestionScan } from './question-scan.js'
import { QuestionStore } from './question-store.js'
import { agentQuestionTools } from './tools.js'

const WorkspaceFilesLive = Layer.mergeAll(MarkdownDocuments.layer, DeferredQuestionFiles.layer).pipe(
  Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
)

const HostEdgeLive = Layer.mergeAll(
  AgentDirectory.layer,
  NativeQuestions.layer,
  QuestionFactsLive,
  QuestionStore.layer.pipe(Layer.provide(StorageDomain.layer)),
  OpenFormAnswers.layer,
)

const AgentQuestionsLive = Layer.merge(Layer.mergeAll(ChildQuestionAttention.layer, NativeQuestionAttention.layer), openFormAnswerer).pipe(
  Layer.provideMerge(Layer.mergeAll(ParentQuestions.layer, ParentFeedback.layer, QuestionScan.layer)),
  Layer.provideMerge(Layer.mergeAll(WorkspaceFilesLive, HostEdgeLive, HostApis.layer)),
)

export default DshxPlugin.make({
  name: 'agent-questions',
  inject: ['agents', 'sessions', 'sessionProjections', 'sessionQuery', 'subagents', 'storageDomain', 'userQuestions'],
  layer: AgentQuestionsLive,
  tools: agentQuestionTools,
})
