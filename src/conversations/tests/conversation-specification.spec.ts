import { presentConversationSpecification } from '../conversation-specification';

describe('Conversation specification name', () => {
  it.each([null, undefined, '', '  ', 'null', ' NULL ', 'None', 'undefined'])('omits an absent name %s', (benchmark_name) => {
    expect(presentConversationSpecification({ benchmark_name })).not.toHaveProperty('name');
    expect(presentConversationSpecification({ benchmark_name, creation_requested: true })).toMatchObject({ name: 'Новый бенчмарк' });
  });

  it('keeps chat metadata out of the benchmark name', () => {
    expect(presentConversationSpecification({ creation_requested: true, title: 'Имя чата' })).toMatchObject({ name: 'Новый бенчмарк' });
  });

  it('keeps a real name and the requirements', () => {
    expect(presentConversationSpecification({ benchmark_name: ' Null hypothesis ', requirements: { goal: 'Reasoning' } }))
      .toMatchObject({ name: 'Null hypothesis', goal: 'Reasoning' });
  });
});
