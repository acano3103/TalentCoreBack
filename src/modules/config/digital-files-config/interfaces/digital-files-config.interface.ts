export interface DigitalFilesReentryConfig {
    /**
     * Si es true, bloquea reingresos de excolaboradores marcados como NO candidatos a recontratación.
     * Si es false, solo muestra el estatus/comentario de forma informativa sin bloquear el reingreso.
     */
    enforceRehireCandidate: boolean;
    /**
     * Meses mínimos que deben transcurrir desde la baja para permitir el reingreso.
     * 0 significa sin restricción de meses.
     */
    minMonthsSinceTermination: number;
}

export interface DigitalFilesOnboardingConfig {
    /**
     * Si es true, envía correo al colaborador/candidato con liga para que suba su documentación.
     * Si es false, RR. HH. gestiona la carga internamente sin enviar ese correo.
     */
    sendDocumentUploadEmail: boolean;
}

export interface DigitalFilesModuleConfig {
    reentry: DigitalFilesReentryConfig;
    onboarding: DigitalFilesOnboardingConfig;
}

export const DEFAULT_DIGITAL_FILES_CONFIG: DigitalFilesModuleConfig = {
    reentry: {
        enforceRehireCandidate: true,
        minMonthsSinceTermination: 0,
    },
    onboarding: {
        sendDocumentUploadEmail: true,
    },
};