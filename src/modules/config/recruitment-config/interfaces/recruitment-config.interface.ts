export interface RecruitmentRequisitionsConfig {
    validateSalaryLevel: boolean;
    validateHeadcount: boolean;
}

export interface RecruitmentModuleConfig {
    requisitions: RecruitmentRequisitionsConfig;
}

export const DEFAULT_RECRUITMENT_CONFIG: RecruitmentModuleConfig = {
    requisitions: {
        validateSalaryLevel: true,
        validateHeadcount: true,
    },
};