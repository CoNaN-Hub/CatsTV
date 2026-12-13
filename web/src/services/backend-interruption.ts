export function isBackendInterruption(error: unknown) {
    if (!(error instanceof Error) || error.name !== "ApiError") return false;
    const { status, reason } = error as Error & { status?: number; reason?: string };
    if (reason === "local_credential_failed" || reason === "local_disk_full") return false;
    return !status || [502, 503, 504].includes(status);
}
