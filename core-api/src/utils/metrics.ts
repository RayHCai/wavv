import { logger } from './logger';

/**
 * Metrics tracking utility for monitoring system health and performance.
 *
 * This module provides structured logging for key system events that can be
 * used for monitoring, alerting, and analytics.
 */

/**
 * Track optimistic locking conflicts
 */
export function trackOptimisticLockConflict(data: {
    resource: 'job' | 'document';
    resourceId: string;
    attempt: number;
    maxRetries: number;
    operation: string;
}): void {
    const severity =
        data.attempt >= data.maxRetries - 1
            ? 'error'
            : data.attempt >= 2
                ? 'warn'
                : 'info';

    logger[severity]('metric.optimistic_lock_conflict', {
        metric_type: 'optimistic_lock_conflict',
        resource: data.resource,
        resource_id: data.resourceId,
        attempt: data.attempt,
        max_retries: data.maxRetries,
        operation: data.operation,
        is_final_retry: data.attempt >= data.maxRetries - 1,
    });
}

/**
 * Track successful job status updates
 */
export function trackJobStatusUpdate(data: {
    jobId: string;
    status: string;
    attempt: number;
    documentId?: string;
    documentStatus?: string;
}): void {
    logger.info('metric.job_status_updated', {
        metric_type: 'job_status_update',
        job_id: data.jobId,
        status: data.status,
        attempt: data.attempt,
        document_id: data.documentId,
        document_status: data.documentStatus,
    });
}

/**
 * Track document state transitions
 */
export function trackDocumentStateTransition(data: {
    documentId: string;
    fromStatus: string;
    toStatus: string;
    jobId?: string;
    phase?: string;
}): void {
    logger.info('metric.document_state_transition', {
        metric_type: 'document_state_transition',
        document_id: data.documentId,
        from_status: data.fromStatus,
        to_status: data.toStatus,
        job_id: data.jobId,
        phase: data.phase,
    });
}

/**
 * Track failed state transitions (invalid transitions)
 */
export function trackInvalidStateTransition(data: {
    documentId: string;
    currentStatus: string;
    targetStatus: string;
    jobId?: string;
    phase?: string;
}): void {
    logger.warn('metric.invalid_state_transition', {
        metric_type: 'invalid_state_transition',
        document_id: data.documentId,
        current_status: data.currentStatus,
        target_status: data.targetStatus,
        job_id: data.jobId,
        phase: data.phase,
    });
}

/**
 * Track job creation (especially duplicate detection)
 */
export function trackJobCreation(data: {
    jobId: string;
    jobName: string;
    documentId?: string;
    wasExisting: boolean;
    phase?: string;
}): void {
    logger.info('metric.job_created', {
        metric_type: 'job_creation',
        job_id: data.jobId,
        job_name: data.jobName,
        document_id: data.documentId,
        was_existing: data.wasExisting,
        phase: data.phase,
    });
}

/**
 * Track retry exhaustion (when all retries fail)
 */
export function trackRetryExhaustion(data: {
    operation: string;
    resourceId: string;
    maxRetries: number;
    error: string;
}): void {
    logger.error('metric.retry_exhaustion', {
        metric_type: 'retry_exhaustion',
        operation: data.operation,
        resource_id: data.resourceId,
        max_retries: data.maxRetries,
        error: data.error,
    });
}
