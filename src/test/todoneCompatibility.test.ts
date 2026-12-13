import { expect, it } from 'vitest';
import { app } from '../../app.config';
import { authStoragePrefix, localCredentialKey } from '../session/authStorageContract';
import { AppRouteName, appRouteDefinitions } from '../router/routes';
import { messages } from '../i18n/messages';

it('preserves published Todone identifiers across framework updates', () => {
  expect(app.name).toBe('Todone');
  expect(messages.session.upgradeHelp).toContain('across Todone tabs');
  expect(appRouteDefinitions[AppRouteName.childHome]).toMatchObject({
    title: 'Todos',
    path: '/todos',
  });
  expect(app.child.link).toBe('My Todos');
  expect(authStoragePrefix('client')).toBe('todone.auth.v1.client.');
  expect(localCredentialKey('client')).toBe('todone.auth.client.localSession');
  expect(app.tableKey).toBe('TODONE_TABLE_NAME');
  expect(app.localDevelopmentKey).toBe('TODONE_LOCAL_DEVELOPMENT');
  expect(app.metricsNamespace).toBe('Todone/Api');
});
