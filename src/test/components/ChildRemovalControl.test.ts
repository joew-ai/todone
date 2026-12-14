import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { Capability } from '../../../shared/authorizationCapabilities';
import ChildRemovalControl from '../../components/ChildRemovalControl.vue';
import { messages } from '../../i18n/messages';
import { sessionControllerKey } from '../../session/injection';

afterEach(() => vi.unstubAllGlobals());

async function submit(status: number, requestId?: string) {
  const send = vi.fn().mockResolvedValue(
    Response.json(
      {
        error: { requestId, message: 'private diagnostic' },
      },
      { status },
    ),
  );
  vi.stubGlobal('fetch', send);
  const session = {
    requestContext: () => ({
      signal: new AbortController().signal,
      isCurrent: () => true,
      credentials: async () => 'test-token',
    }),
  };
  const wrapper = mount(ChildRemovalControl, {
    props: {
      member: {
        memberId: 'member',
        username: 'child',
        role: 'child',
        activationState: 'ACTIVE',
        allowedActions: [Capability.childRemove],
      },
    },
    global: { provide: { [sessionControllerKey as symbol]: session } },
  });
  await wrapper.get('button.link').trigger('click');
  await wrapper.get('form').trigger('submit');
  await flushPromises();
  return { wrapper, send };
}

it.each(['safe-request', 'x9-A_Bc=', undefined, '<unsafe>'])(
  'blocks resubmission and exposes only a safe request ID after a partial removal (%s)',
  async (id) => {
    const { wrapper, send } = await submit(500, id);
    const alert = wrapper.get('[role=alert]').text();
    expect(alert).toContain(messages.parentAccounts.uncertain);
    expect(alert).not.toContain('private diagnostic');
    if (id && id !== '<unsafe>') expect(alert).toContain(id);
    else expect(alert).toBe(messages.parentAccounts.uncertain);
    expect(wrapper.get('dialog').attributes('open')).toBeDefined();
    expect(wrapper.get('button[type=submit]').attributes('disabled')).toBeDefined();
    expect(wrapper.get('button.link').attributes('disabled')).toBeDefined();
    await wrapper.get('form').trigger('submit');
    expect(send).toHaveBeenCalledOnce();
    expect(wrapper.emitted('changed')).toBeUndefined();
    wrapper.unmount();
  },
);

it('closes and requests an authoritative refresh on a pre-deactivation conflict', async () => {
  const { wrapper } = await submit(409);
  expect(wrapper.get('dialog').attributes('open')).toBeUndefined();
  expect(wrapper.emitted('changed')).toHaveLength(1);
  wrapper.unmount();
});
