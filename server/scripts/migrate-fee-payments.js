// One-time fix for fee payments saved before the verified-payment flow:
//  - every row gets a source (online when it has a gateway order, else offline);
//  - old online attempts left "Pending" (checkout opened, never confirmed) become
//    "Initiated", so they show as "Not completed" and do not block new payments.
//    They can still be confirmed through "Check status" / the gateway webhook.
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import FeePayment from '../src/models/FeePayment.js';

dotenv.config();
await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/dms');

const online = await FeePayment.updateMany(
  { source: { $exists: false }, razorpayOrderId: { $type: 'string', $ne: '' } },
  { $set: { source: 'online' } }
);
const offline = await FeePayment.updateMany({ source: { $exists: false } }, { $set: { source: 'offline' } });
const stale = await FeePayment.updateMany(
  { status: 'Pending', source: 'online', $or: [{ razorpayPaymentId: null }, { razorpayPaymentId: { $exists: false } }] },
  { $set: { status: 'Initiated' } }
);
await FeePayment.syncIndexes();
console.log(`Source set: ${online.modifiedCount} online, ${offline.modifiedCount} offline. Old unfinished attempts reset: ${stale.modifiedCount}.`);
await mongoose.disconnect();
