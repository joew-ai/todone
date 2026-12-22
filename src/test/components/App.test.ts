import { app } from '../../../app.config';
import { parentCapabilities, childCapabilities } from '../../../tests/helpers/capabilityFixtures';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { activeCapabilities, applyMembershipContext } from '../../presentation/appContext';
import { appRouteDefinitions } from '../../router/routes';
import { mount } from '@vue/test-utils';
import App from '../../App.vue';

describe('App', () => {
  afterEach(() => applyMembershipContext(null));

  it.each(['parent', 'child'] as const)(
    'shows only available %s navigation as links',
    async (role) => {
      activeCapabilities.value = role === 'parent' ? parentCapabilities : childCapabilities;
      const router = createRouter({
        history: createMemoryHistory(),
        routes: Object.values(appRouteDefinitions).map(({ name, path }) => ({
          name,
          path,
          component: { template: '<h2>Route</h2>' },
        })),
      });
      await router.push(role === 'child' ? app.child.path : '/family');
      await router.isReady();
      const wrapper = mount(App, { global: { plugins: [router] } });
      const navigation = wrapper.get('nav');
      expect(
        wrapper
          .get('header')
          .findAll('a')
          .map((link) => link.attributes('href')),
      ).toEqual(
        role === 'child' ? [app.child.path] : ['/family', '/todos', '/routines', '/todos/new'],
      );
      expect(navigation.findAll('a').map((link) => link.attributes('href'))).toEqual(
        role === 'child' ? [app.child.path] : ['/family', '/todos', '/routines'],
      );
      if (role === 'parent') expect(navigation.get('a[href="/routines"] svg').exists()).toBe(true);
      expect(navigation.get('[aria-current="page"]').attributes('href')).toBe(
        role === 'child' ? app.child.path : '/family',
      );
      expect(navigation.findAll('button')).toHaveLength(0);
      if (role === 'parent') expect(wrapper.get('header').text()).toContain('Create Todo');
      else expect(wrapper.get('header').text()).not.toContain('Create Todo');
      wrapper.unmount();
    },
  );

  it('has one h1, a skip link, and the production bootstrap surface', () => {
    const wrapper = mount(App, {
      global: {
        stubs: {
          RouterView: { template: '<section data-testid="production-bootstrap" />' },
        },
      },
    });
    expect(wrapper.get('h1').text()).toBe(app.name);
    expect(wrapper.get('h1 svg').exists()).toBe(true);
    expect(wrapper.get('h1 svg').attributes('viewBox')).toBe('0 0 24 24');
    expect(wrapper.findAll('h1')).toHaveLength(1);
    expect(wrapper.get('a.skip-link').attributes('href')).toBe('#main-content');
    expect(wrapper.get('#main-content').exists()).toBe(true);
    expect(wrapper.get('[data-testid="production-bootstrap"]').exists()).toBe(true);
    expect(wrapper.text()).not.toContain('Temporary sign-in');
  });
});
