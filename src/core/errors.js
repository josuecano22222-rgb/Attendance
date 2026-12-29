export class AppError extends Error {
  constructor(code, message, status = 400, details = undefined) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}
export const bad = (message, details) => new AppError('VALIDATION', message, 400, details);
export const notFound = (message) => new AppError('NOT_FOUND', message, 404);
export const conflict = (message, details) => new AppError('CONFLICT', message, 409, details);
