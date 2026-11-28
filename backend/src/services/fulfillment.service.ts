import { prisma } from '../prisma.js';

export interface FulfillmentParams {
  orderId: string;
  gateway: 'CASHFREE' | 'INSTAMOJO' | 'RAZORPAY';
  gatewayOrderId?: string;
  gatewayPaymentId: string;
  paymentMethod?: string;
  rawResponse?: any;
}

export class FulfillmentService {
  /**
   * Fulfills an order securely, atomically, and idempotently
   */
  async fulfillOrder(params: FulfillmentParams): Promise<{
    success: boolean;
    orderId: string;
    itemType: string;
    message: string;
    alreadyFulfilled?: boolean;
    trackTitle?: string;
  }> {
    const { orderId, gateway, gatewayOrderId, gatewayPaymentId, paymentMethod, rawResponse } = params;

    const transaction = await prisma.paymentTransaction.findUnique({ where: { orderId }, include: { track: true } });
    if (!transaction?.userId || transaction.gateway !== gateway || !gatewayPaymentId ||
        (transaction.gatewayOrderId && transaction.gatewayOrderId !== gatewayOrderId)) {
      throw new Error('Verified payment does not match an authenticated order');
    }
    const rows = await prisma.$queryRawUnsafe<any[]>(
      'SELECT public.fulfill_order_atomic($1, $2, $3, $4, $5) AS res',
      orderId, gateway, gatewayOrderId || orderId, gatewayPaymentId, paymentMethod || gateway
    );
    const result = rows[0]?.res;
    if (!result?.success) throw new Error('Atomic payment fulfillment failed');
    if (rawResponse) {
      await prisma.paymentTransaction.updateMany({
        where: { orderId },
        data: { rawResponse: typeof rawResponse === 'string' ? rawResponse : JSON.stringify(rawResponse) },
      });
    }
    return {
      success: true,
      orderId,
      itemType: result.itemType,
      message: result.message || 'Payment verified and access granted.',
      alreadyFulfilled: Boolean(result.alreadyFulfilled),
      trackTitle: transaction.track?.titleEnglish,
    };
  }

  /**
   * Marks a transaction as FAILED
   */
  async failOrder(orderId: string, errorMessage: string, rawResponse?: any): Promise<void> {
    try {
      await prisma.paymentTransaction.updateMany({
        where: { orderId, status: { not: 'SUCCESS' } },
        data: {
          status: 'FAILED',
          errorMessage,
          rawResponse: rawResponse ? JSON.stringify(rawResponse) : undefined,
        },
      });
    } catch (err) {
      console.error(`Error marking order ${orderId} as failed:`, err);
    }
  }
}

export const fulfillmentService = new FulfillmentService();

