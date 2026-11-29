import { Schema } from 'effect'
import { defineApi, method } from '@dshfiles/dshx/api'
import { keepAwakeStatusSchema, type KeepAwakeStatus } from './keeper.js'

const compactJson = (output: KeepAwakeStatus): string => JSON.stringify(output)

export const keepAwakeApi = defineApi({
  id: 'keep-awake',
  version: 1,
  owner: '@dshfiles/keep-awake',
  methods: {
    status: method({
      input: Schema.Struct({}),
      output: keepAwakeStatusSchema,
      description:
        'Report whether this Host currently holds an OS sleep inhibitor, which turns or jobs keep it held, and the one recorded finding when the platform tool is missing. Read-only.',
      tool: { name: 'keep_awake_status', readOnly: true, render: compactJson },
    }),
  },
})
