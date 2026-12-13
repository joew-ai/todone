// Public, build-time configuration. Keep identifiers stable across upgrades.
export const app = {
  id: 'todone',
  name: 'Todone',
  shortName: 'Todone',
  description: 'Private family task tracking',
  child: { path: '/todos', title: 'Todos', link: 'My Todos' },
  proxyKey: 'TODONE_API_PROXY_TARGET',
  localDevelopmentKey: 'TODONE_LOCAL_DEVELOPMENT',
  tableKey: 'TODONE_TABLE_NAME',
  metricsNamespace: 'Todone/Api',
} as const;
