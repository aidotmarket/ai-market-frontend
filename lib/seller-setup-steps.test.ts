import {expect,it} from 'vitest';
import {SELLER_SETUP_STEPS,sellerSetupStepLabel} from './seller-setup-steps';
const totp=SELLER_SETUP_STEPS.find(s=>s.id==='totp_enabled')!;
it.each([
 ['done, password seller without 2FA',true,{totp_enabled:false},'Sign-in security'],
 ['missing, password seller without 2FA',false,{totp_enabled:false},'2FA'],
 ['done, 2FA really on',true,{totp_enabled:true},'2FA'],
 ['done, provider-managed',true,{totp_enabled:false,two_factor_setup_reason:'two_factor_managed_by_provider'},'Provider sign-in'],
 ['missing, provider-managed',false,{totp_enabled:false,two_factor_setup_reason:'two_factor_managed_by_provider'},'Provider sign-in'],
 ['done, no user',true,null,'Sign-in security'],
] as const)('%s',(_,done,user,label)=>{expect(sellerSetupStepLabel(totp,done,user)).toBe(label);});
it('leaves other step labels alone',()=>{
 for(const step of SELLER_SETUP_STEPS.filter(s=>s.id!=='totp_enabled'))expect(sellerSetupStepLabel(step,true,{totp_enabled:false})).toBe(step.label);
});
