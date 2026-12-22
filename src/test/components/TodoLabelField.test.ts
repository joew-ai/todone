import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import TodoLabelField from '../../components/TodoLabelField.vue';
import { createTodoLabel, listTodoLabels } from '../../services/todoClient';
import { sessionControllerKey } from '../../session/injection';

vi.mock('../../services/todoClient', () => ({
  listTodoLabels: vi.fn(),
  createTodoLabel: vi.fn(),
}));

function mountField() {
  const request = {
    credentials: vi.fn(),
    isCurrent: () => true,
    signal: new AbortController().signal,
  };
  const session = { requestContext: () => request } as never;
  return mount(TodoLabelField, {
    props: { modelValue: '', inputId: 'label' },
    global: { provide: { [sessionControllerKey as symbol]: session } },
  });
}
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
});

describe('TodoLabelField', () => {
  it('debounces rapid label searches to the last prefix and cancels in-flight requests', async () => {
    vi.useFakeTimers();
    let resolveFirst!: (value: Awaited<ReturnType<typeof listTodoLabels>>) => void;
    vi.mocked(listTodoLabels)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ kind: 'success', data: { labels: [] } });
    const wrapper = mountField();
    await flushPromises();
    expect(listTodoLabels).toHaveBeenCalledTimes(1);
    const firstSignal = vi.mocked(listTodoLabels).mock.calls[0]![1]!.signal!;
    expect(firstSignal.aborted).toBe(false);
    const input = wrapper.get('input');
    await input.setValue('b');
    await input.setValue('be');
    await input.setValue('bed');
    expect(listTodoLabels).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(199);
    expect(listTodoLabels).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await flushPromises();
    expect(firstSignal.aborted).toBe(true);
    expect(listTodoLabels).toHaveBeenCalledTimes(2);
    expect(vi.mocked(listTodoLabels).mock.calls[1]?.[1]).toMatchObject({ prefix: 'bed' });
    expect(vi.mocked(listTodoLabels).mock.calls[1]?.[1]?.signal).toBeInstanceOf(AbortSignal);
    resolveFirst({
      kind: 'success',
      data: { labels: [{ labelId: 'stale', displayName: 'Stale' }] },
    });
    await flushPromises();
    expect(wrapper.text()).not.toContain('Stale');
    wrapper.unmount();
  });

  it('stops a debounced lookup and clears loading when input exceeds the label limit', async () => {
    vi.useFakeTimers();
    vi.mocked(listTodoLabels).mockResolvedValue({ kind: 'success', data: { labels: [] } });
    const wrapper = mountField();
    await flushPromises();
    await wrapper.get('input').setValue('a'.repeat(41));
    await vi.advanceTimersByTimeAsync(250);
    await flushPromises();
    expect(listTodoLabels).toHaveBeenCalledTimes(1);
    expect(wrapper.get('[role=alert]').text()).toContain('Enter a label of 1 to 40 characters.');
    wrapper.unmount();
  });

  it('selects a suggestion and creates a new label using combobox keys', async () => {
    vi.useFakeTimers();
    vi.mocked(listTodoLabels).mockImplementation(async (_request, options) => ({
      kind: 'success',
      data: {
        labels: (options?.prefix ?? '').toLowerCase().startsWith('b')
          ? [{ labelId: 'bedtime', displayName: 'Bedtime' }]
          : [],
      },
    }));
    vi.mocked(createTodoLabel).mockResolvedValue({
      kind: 'success',
      data: { labelId: 'morning', displayName: 'Morning' },
    });
    const wrapper = mountField();
    await flushPromises();
    const input = wrapper.get('input');
    await input.trigger('focus');
    await input.setValue('be');
    await vi.advanceTimersByTimeAsync(200);
    await flushPromises();
    expect(wrapper.find('[role="listbox"]').exists()).toBe(true);
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['bedtime']);
    await input.setValue('Morning');
    await vi.advanceTimersByTimeAsync(200);
    await flushPromises();
    expect(wrapper.find('[role="listbox"]').text()).toContain('Create “Morning”');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(createTodoLabel).toHaveBeenCalledWith(expect.anything(), 'Morning');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['morning']);
    await input.trigger('focus');
    await input.setValue('x');
    await input.trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
