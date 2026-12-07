export class AppError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export function parse(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new AppError(400, 'VALIDATION', 'הנתונים שנשלחו אינם תקינים', { field: issue?.path?.join('.') });
  }
  return r.data;
}

export function errorHandler(err, req, res, _next) {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
  }
  if (err?.code === '23505') {
    return res.status(409).json({ error: { code: 'CONFLICT', message: 'הרשומה כבר קיימת' } });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'בקשה לא תקינה' } });
  }
  console.error(err);
  res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'אירעה שגיאה בשרת. נסו שוב.' } });
}
