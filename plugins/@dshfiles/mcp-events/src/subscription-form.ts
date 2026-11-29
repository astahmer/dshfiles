import * as Schema from 'effect/Schema'

/** Who receives a subscription created in Settings: an agent's inbox, one agent thread per key, or one thread. */
export const receiverKinds = ['agent-inbox', 'agent-per-key', 'thread'] as const
export type ReceiverKind = (typeof receiverKinds)[number]

const formFields = Schema.Struct({
  serverId: Schema.String.check(Schema.isMinLength(1, { message: 'Choose a server.' })),
  name: Schema.String.check(Schema.isMinLength(1, { message: 'Choose an event.' })),
  argumentsJson: Schema.String,
  receiver: Schema.Literals(receiverKinds),
  agent: Schema.String,
  keyPath: Schema.String,
  sessionId: Schema.String,
  maxEvents: Schema.String,
})

const decodeArgumentsOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))

/** Every field problem at once, so the form shows each next to its field. */
const issuesOf = (form: typeof formFields.Type): Array<{ readonly path: ReadonlyArray<PropertyKey>; readonly issue: string }> => {
  const issues: Array<{ readonly path: ReadonlyArray<PropertyKey>; readonly issue: string }> = []
  if (form.argumentsJson.trim() !== '' && decodeArgumentsOption(form.argumentsJson)._tag === 'None')
    issues.push({ path: ['argumentsJson'], issue: 'Arguments must be a JSON object, e.g. {"channel": "general"}.' })
  if (form.receiver !== 'thread' && form.agent === '') issues.push({ path: ['agent'], issue: 'Choose the agent that owns this subscription.' })
  if (form.receiver === 'thread' && form.sessionId === '') issues.push({ path: ['sessionId'], issue: 'Choose the thread that receives the events.' })
  if (form.receiver === 'agent-per-key' && !/^\/\S{1,200}$/.test(form.keyPath))
    issues.push({ path: ['keyPath'], issue: 'Use a JSON Pointer into the event data, e.g. /channel/id.' })
  if (form.maxEvents.trim() !== '' && !/^[1-9][0-9]{0,5}$/.test(form.maxEvents.trim()))
    issues.push({ path: ['maxEvents'], issue: 'Leave empty, or a whole number of events.' })
  return issues
}

const formSchema = formFields.check(Schema.makeFilter(issuesOf))

export type SubscriptionForm = typeof formFields.Type

export const subscriptionFormSchema = Schema.toStandardSchemaV1(formSchema)

export const subscriptionFormDefaults: SubscriptionForm = {
  serverId: '',
  name: '',
  argumentsJson: '',
  receiver: 'agent-inbox',
  agent: '',
  keyPath: '',
  sessionId: '',
  maxEvents: '',
}

const decodeArguments = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))

/** The `subscribe` input for a valid form. */
export const toSubscribeInput = (form: SubscriptionForm) => {
  const base = {
    serverId: form.serverId,
    name: form.name,
    arguments: form.argumentsJson.trim() === '' ? {} : decodeArguments(form.argumentsJson),
  }
  const limit = form.maxEvents.trim() === '' ? {} : { maxEvents: Number(form.maxEvents.trim()) }
  if (form.receiver === 'thread') return { ...base, ...limit, sessionId: form.sessionId }
  if (form.receiver === 'agent-per-key') return { ...base, ...limit, agent: form.agent, routing: 'per-key' as const, keyPath: form.keyPath }
  return { ...base, ...limit, agent: form.agent, routing: 'inbox' as const }
}
