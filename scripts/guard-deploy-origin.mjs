if (process.env.VERCEL_ENV === 'production' && process.env.MKM_DEPLOY_GATE !== '1') {
  console.error('Production releases require the guarded deploy command from clean, PR-merged main.');
  process.exitCode = 1;
}
