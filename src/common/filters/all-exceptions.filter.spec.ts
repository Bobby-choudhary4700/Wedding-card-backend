import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { toErrorResponse } from './all-exceptions.filter.js';

describe('toErrorResponse', () => {
  it('maps a built-in exception to its status-derived code', () => {
    expect(toErrorResponse(new NotFoundException('No such template'))).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'No such template' } },
    });
  });

  it('keeps a custom code and details', () => {
    const ex = new ConflictException({
      code: 'SLUG_TAKEN',
      message: 'Slug already in use',
      details: { slug: 'a' },
    });
    expect(toErrorResponse(ex).body).toEqual({
      error: {
        code: 'SLUG_TAKEN',
        message: 'Slug already in use',
        details: { slug: 'a' },
      },
    });
  });

  it('turns an array of messages into details', () => {
    const ex = new BadRequestException(['email: Invalid email']);
    expect(toErrorResponse(ex).body.error).toEqual({
      code: 'BAD_REQUEST',
      message: 'Request validation failed',
      details: ['email: Invalid email'],
    });
  });

  it('handles a string response body', () => {
    expect(toErrorResponse(new HttpException('Teapot', 418)).body).toEqual({
      error: { code: 'I_AM_A_TEAPOT', message: 'Teapot' },
    });
  });

  it('never leaks internals of unknown errors', () => {
    const result = toErrorResponse(new Error('password=hunter2 at db.ts:12'));
    expect(result).toEqual({
      status: 500,
      body: {
        error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' },
      },
    });
  });
});
