import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import { PaletteActions } from '@dshfiles/command-palette/palette-contract'
import { createApiClient, defineClient, useResource, type ToastsService } from '@dshfiles/dshx/client'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import { Spinner } from '@dshfiles/plugin-ui/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { SquareArrowOutUpRightIcon } from '@dshfiles/plugin-ui/icons'
import { errorMessage } from '@dshfiles/plugin-ui/query'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { useState, type JSX } from 'react'
import { openInIdeApi } from './api.js'
import { OpenInIdeUi } from './ui-model.js'

const SETTINGS_READ = { staleTime: 30_000, pollInterval: 120_000 } as const

export default defineClient({
  name: '@dshfiles/open-in-ide',
  inject: ['slots', 'sessions'],
  setup(ctx, decorate, metadata) {
    const api = createApiClient(ctx, openInIdeApi)
    const toast: ToastsService | undefined = metadata?.plugin?.toast
    const cwdOf = (sessionId: string): string | undefined => {
      const cwd = ctx.sessions.list.getSnapshot().byId[SessionId(sessionId)]?.cwd
      return cwd === undefined || cwd.length === 0 ? undefined : cwd
    }
    const openThread = async (sessionId: string, cwd: string | undefined): Promise<void> => {
      try {
        const opened = await api.open(cwd === undefined ? { sessionId } : { sessionId, path: cwd })
        toast?.show({ title: OpenInIdeUi.opened(opened), tone: 'success', duration: 3_000 })
      } catch (error) {
        toast?.show({
          title: 'The folder did not open',
          description: errorMessage(error, 'The Host did not answer. Reload the page and try again.'),
          tone: 'danger',
        })
      }
    }

    const HeaderButton = decorate((props: { readonly sessionId: string }): JSX.Element | null => {
      const settings = useResource(openInIdeApi, 'settings', {}, SETTINGS_READ)
      const [busy, setBusy] = useState(false)
      if (settings.data?.headerButton === false) return null
      const label = OpenInIdeUi.label(settings.data?.application ?? 'Rider')
      return (
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="dshx-root dshx:size-8 dshx:pointer-coarse:size-touch"
                aria-label={label}
                data-open-in-ide=""
                disabled={busy}
                onClick={() => {
                  setBusy(true)
                  void openThread(props.sessionId, cwdOf(props.sessionId)).finally(() => setBusy(false))
                }}
              >
                {busy ? <Spinner /> : <SquareArrowOutUpRightIcon />}
              </Button>
            </TooltipTrigger>
            <TooltipContent className="dshx-root">{label}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )
    })
    ctx.slots.inject('conversation.session.header.utilities', () =>
      ctx.slots.register(
        { name: 'conversation.session.header.utilities', id: 'dshfiles-open-in-ide', order: 30, inject: sessionId => ({ sessionId }) },
        HeaderButton,
      ),
    )

    let application = 'Rider'
    void api
      .settings({})
      .then(value => {
        application = value.application
      })
      .catch(() => undefined)
    metadata?.plugin?.add(PaletteActions, {
      id: '@dshfiles/open-in-ide/open',
      label: () => OpenInIdeUi.label(application),
      aliases: ['open in ide', 'open in rider', 'rider', 'ide', 'editor', 'open folder'],
      icon: <SquareArrowOutUpRightIcon className="dshx:size-4" />,
      group: 'action',
      isAvailable: context => context.thread !== null,
      run: context => {
        if (context.thread !== null) return openThread(context.thread.id, context.thread.cwd.length === 0 ? undefined : context.thread.cwd)
      },
    })
  },
})
