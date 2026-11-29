import type { ConnectorManifest } from '@lnkpi/shared'

export const CONNECTOR_CATALOG: readonly ConnectorManifest[] = [
  {
    id: 'filesystem-demo',
    label: 'Filesystem（示例）',
    description: '在受限会话目录中读写文件，用于画布素材与产物回灌。',
    transport: {
      kind: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem@2.4.1', '$CONNECTOR_ROOT'],
    },
    auth: { kind: 'none' },
    toolPolicy: { approval: 'prompt' },
    // 官方 filesystem server 的全部路径型参数：runtime 守卫对每个参数逐个做 root 内校验。
    // list_allowed_directories 无路径参数，显式声明为空数组（表示已审阅、无需守卫）。
    pathArgs: {
      write_file: ['path'],
      edit_file: ['path'],
      read_file: ['path'],
      read_multiple_files: ['paths'],
      list_directory: ['path'],
      directory_tree: ['path'],
      create_directory: ['path'],
      move_file: ['source', 'destination'],
      search_files: ['path'],
      get_file_info: ['path'],
      list_allowed_directories: [],
    },
    scopes: {},
  },
]
