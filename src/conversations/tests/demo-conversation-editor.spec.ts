import { editableDemoExamples } from '../demo-conversation-editor.service';

describe('Demo editor example normalization', () => {
  it('keeps normalized examples including explanations unchanged', () => {
    const examples = [{ input: 'Question', output: 'B', explanation: 'Because' }];
    expect(editableDemoExamples({ examples })).toEqual(examples);
  });

  it('keeps all ten MCQA options and converts the zero-based correct index', () => {
    const options = Array.from({ length: 10 }, (_, index) => `Choice ${index}`);
    const [example] = editableDemoExamples({ examples: [{ input: 'Chemistry?', task: { options, correct_index: 9 } }] });
    expect(example.output).toBe('J');
    expect(example.input).toBe(`Chemistry?\n${options.map((label, index) => `${String.fromCharCode(65 + index)}. ${label}`).join('\n')}`);
  });

  it('does not duplicate options already present in the input', () => {
    const input = 'Which?\nA. Apple\nB. Banana';
    expect(editableDemoExamples({ examples: [{ input, task: { options: ['Apple', 'Banana'], correct_index: 0 } }] }))
      .toEqual([{ input, output: 'A' }]);
  });

  it('supports named answer keys and does not expose internal result config', () => {
    expect(editableDemoExamples({ config: { privateEndpoint: 'internal' }, examples: [{ task: {
      question: 'Which?', choices: { X: 'Yes', Y: 'No' }, correct_answer: 'Y', explanation: 'Reason',
    } }] })).toEqual([{ input: 'Which?\nX. Yes\nY. No', output: 'Y', explanation: 'Reason' }]);
  });

  it('returns no invented results for a brief-only chat', () => {
    expect(editableDemoExamples(null)).toEqual([]);
    expect(editableDemoExamples({ examples: 'broken' })).toEqual([]);
  });
});
