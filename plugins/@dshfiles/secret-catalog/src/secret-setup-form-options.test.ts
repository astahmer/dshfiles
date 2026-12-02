import { FieldApi, FormApi } from '@dshfiles/plugin-ui/form'
import { describe, expect, it } from 'vitest'
import { clearSecretValue, secretSetupFormValidation } from './secret-setup-form-options.js'
import { SecretSetupModel } from './secret-setup-model.js'

/** The setup form's validation, submitted once with a typed value; `onSubmit` sees the form as the component does. */
const submittedForm = async (onSubmit: typeof clearSecretValue) => {
  const form = new FormApi({
    defaultValues: { ...SecretSetupModel.draftDefaults({ suggestedAlias: 'OPENAI_API_KEY' }), value: 'sk-test' },
    ...secretSetupFormValidation,
    onSubmit: ({ formApi }) => onSubmit(formApi),
  })
  form.mount()
  new FieldApi({ form, name: 'value' }).mount()
  await form.handleSubmit()
  return form
}

describe('clearSecretValue', () => {
  it('clears the submitted value without showing the minimum-length error', async () => {
    const form = await submittedForm(clearSecretValue)
    expect(form.getFieldValue('value')).toBe('')
    expect(form.getFieldMeta('value')?.errors).toEqual([])
  })

  it('still reports a value the user empties after submitting', async () => {
    const form = await submittedForm(clearSecretValue)
    form.setFieldValue('value', '')
    expect(form.getFieldMeta('value')?.errors).not.toEqual([])
  })
})
