import { revalidateLogic } from '@dshfiles/plugin-ui/form'
import { SecretSetupModel } from './secret-setup-model.js'

/** Validate on blur until the first submit, then on every change. */
export const secretSetupFormValidation = {
  validationLogic: revalidateLogic({ mode: 'blur', modeAfterSubmission: 'change' }),
  validators: { onDynamic: SecretSetupModel.draftSchema },
} as const

interface SecretValueField {
  setFieldValue(field: 'value', updater: string, opts?: { readonly dontValidate?: boolean }): void
}

/**
 * Forget the typed value once it is handed to the Host, or once it would duplicate a stored alias. After a submit the
 * form validates on change, so a validated clear would flash "at least 1 character" under an answered request.
 */
export const clearSecretValue = (form: SecretValueField): void => {
  form.setFieldValue('value', '', { dontValidate: true })
}
