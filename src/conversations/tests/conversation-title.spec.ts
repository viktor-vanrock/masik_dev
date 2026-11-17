import { presentConversationTitle } from '../conversation-title';

describe('Conversation title presentation', () => {
  it.each([undefined, null, '', '   '])('uses the saved benchmark name for an unset title %j', title => {
    expect(presentConversationTitle({ id: 'chat', title }, { benchmark_name: ' Налоговый тест ' }))
      .toEqual({ id: 'chat', title: 'Налоговый тест' });
  });

  it.each(['Обсуждение с командой', 'Новый бенчмарк'])('preserves the explicit chat title %s independently of the benchmark name', title => {
    expect(presentConversationTitle({ title }, { benchmark_name: 'Налоговый тест' })).toEqual({ title });
  });

  it.each([null, [], {}, { benchmark_name: 'null' }, { benchmark_name: 12 }])('retains a default title for invalid context %j', context => {
    expect(presentConversationTitle({ title: 'Новый бенчмарк' }, context)).toEqual({ title: 'Новый бенчмарк' });
  });
});
