import { Body, Controller, Inject, Injectable, Post, Req } from '@nestjs/common';
import { paymentIntentRequest } from '@abos/contracts';
import type { z } from 'zod';
import { RequireIdempotency } from '../common/decorators.js';
import { AppError } from '../common/errors.js';
import type { AppRequest } from '../common/request.js';
import { TenantScope } from '../common/tenant-scope.js';
import { ZodPipe } from '../common/zod.pipe.js';
import { loadTerminal, POS } from './common.js';

type IntentInput = z.infer<typeof paymentIntentRequest>;

/** What a payment gateway adapter provides once one is chosen (decision D-3). */
export interface PaymentGateway {
  readonly name: string;
  createIntent(
    input: IntentInput & { tenantId: string; currency: string },
  ): Promise<{ id: string; status: string }>;
}

/**
 * Gateway payments at the POS. No adapter exists yet, so every request is refused with
 * provider_not_configured after the usual checks; payments are recorded by the cashier instead.
 */
@Injectable()
export class PaymentGatewayService {
  constructor(@Inject(TenantScope) private readonly scope: TenantScope) {}

  /** Null until a gateway adapter is built and configured. */
  readonly gateway: PaymentGateway | null = null;

  createIntent(req: AppRequest, input: IntentInput): Promise<never> {
    return this.scope.run(
      req,
      'pos.sell',
      async (tx, ctx) => {
        await loadTerminal(tx, ctx, input.terminalId, { active: true });
        throw new AppError(
          'provider_not_configured',
          'No payment gateway is set up. Record the payment instead.',
        );
      },
      POS,
    );
  }
}

@Controller('pos/payment-intents')
export class PaymentGatewayController {
  constructor(@Inject(PaymentGatewayService) private readonly svc: PaymentGatewayService) {}

  @Post()
  @RequireIdempotency()
  create(@Body(new ZodPipe(paymentIntentRequest)) body: IntentInput, @Req() req: AppRequest) {
    return this.svc.createIntent(req, body);
  }
}
