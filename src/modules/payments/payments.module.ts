import { Module } from '@nestjs/common';
import { PaymentGateway, RazorpayGateway } from './razorpay.gateway.js';

@Module({
  providers: [{ provide: PaymentGateway, useClass: RazorpayGateway }],
  exports: [PaymentGateway],
})
export class PaymentsModule {}
