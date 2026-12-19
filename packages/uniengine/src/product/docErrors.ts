export type LossCode = 'quiz.expand' | 'code.layout' | 'table.structure' | 'figure.3d' | 'page.layout';

export interface DocLoss {
  key: string;
  code: LossCode;
  reason: string;
  replacement: string;
  confirmed: boolean;
}

export class DocExportError extends Error {
  readonly code: string;
  readonly losses?: DocLoss[];
  constructor(code: string, losses?: DocLoss[]) {
    super(code);
    if (losses) this.losses = losses;
    this.name = 'DocExportError';
    this.code = code;
  }
}
