const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validatePricing}=require('../dist/modules/billing/pricing');
const base={purchaseMode:'FIXED_TERM',pricingMode:'FIXED',termDays:90,termMinor:1200,stripeTermPriceId:'price_finite',trialDays:0,meters:[]};
test('finite seat terms validate while lifetime and invalid durations are rejected',()=>{
 assert.doesNotThrow(()=>validatePricing(base,true));
 for(const override of [{purchaseMode:'LIFETIME'},{termDays:0},{termDays:-1},{termDays:1096},{termDays:Infinity},{termDays:1.5},{termMinor:0}])assert.throws(()=>validatePricing({...base,...override},true));
});
test('one-time terms cannot accidentally include renewal, trials or metering',()=>{
 for(const override of [{stripeMonthlyPriceId:'price_month'},{stripeYearlyPriceId:'price_year'},{trialDays:7},{pricingMode:'MIXED'},{stripeMeteredPriceId:'price_usage'}])assert.throws(()=>validatePricing({...base,...override},true));
});
test('draft can omit one-time Price but publication must supply it',()=>{
 assert.doesNotThrow(()=>validatePricing({...base,stripeTermPriceId:undefined}));
 assert.throws(()=>validatePricing({...base,stripeTermPriceId:undefined},true));
 assert.throws(()=>validatePricing({...base,purchaseMode:'RECURRING'},true));
});
