import { defineLocale } from '@dshfiles/dshx/client'

export const MENTIONS_LOCALE_NAMESPACE = 'dshfiles.mentions'

const en = {
  'scope.all': 'Threads and files',
  'scope.thread': 'Threads',
  'scope.file': 'Files',
  'hint.all': 'Narrow it: @t: threads, @f: files, @agent: agents, @skill: skills, @mcp: MCP servers, @b: backlog items',
  'hint.thread': 'Threads only. Type @f: for files instead',
  'hint.file': 'Files only. Type @t: for threads instead',
  subagent: 'subagent',
  noCwd: '(no cwd)',
  crumbRoot: 'Workspace',
  'time.now': 'now',
  'time.minutes': '{n}min',
  'time.hours': '{n}h',
  'time.days': '{n}d',
  'time.months': '{n}mo',
  'time.years': '{n}y',
} as const

const zh = {
  'scope.all': '对话与文件',
  'scope.thread': '对话',
  'scope.file': '文件',
  'hint.all': '缩小范围：@t: 对话，@f: 文件，@agent: 智能体，@skill: 技能，@mcp: MCP 服务器，@b: 待办',
  'hint.thread': '仅对话。输入 @f: 改为搜索文件',
  'hint.file': '仅文件。输入 @t: 改为搜索对话',
  subagent: '子智能体',
  noCwd: '（无工作目录）',
  crumbRoot: '工作区',
  'time.now': '刚刚',
  'time.minutes': '{n}分钟',
  'time.hours': '{n}小时',
  'time.days': '{n}天',
  'time.months': '{n}个月',
  'time.years': '{n}年',
} as const

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    'dshfiles.mentions': keyof typeof en
  }
}

export const mentionsLocale = defineLocale(MENTIONS_LOCALE_NAMESPACE, { en, zh })
