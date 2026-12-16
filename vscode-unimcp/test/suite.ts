import './mockVscode';
import { runCompanionTests } from './companion.test';
import { runEnvironmentTests } from './environment.test';
import { runMcpTests } from './mcp.test';
import { runPtcGatewayTests } from './ptcGateway.test';
import { runUniagentsMcpTests } from './uniagentsMcp.test';
import { runRpcMonitorTests } from './rpcMonitor.test';
import { runCliRunnerTests } from './cliRunner.test';
import { runSessionOpsTests } from './sessionOps.test';
import { runUniConsoleUiTests } from './uniconsoleUi.test';

async function main() {
  console.log('==========================================');
  console.log('Running UniConsole Automated Test Suite');
  console.log('==========================================\n');

  try {
    await runCompanionTests();
    console.log('');
    await runEnvironmentTests();
    console.log('');
    await runMcpTests();
    console.log('');
    await runPtcGatewayTests();
    console.log('');
    await runUniagentsMcpTests();
    console.log('');
    await runRpcMonitorTests();
    console.log('');
    await runCliRunnerTests();
    console.log('');
    await runSessionOpsTests();
    console.log('');
    await runUniConsoleUiTests();
    console.log('\n==========================================');
    console.log('ALL UNIT TESTS PASSED SUCCESSFULLY!');
    console.log('==========================================');
    process.exit(0);
  } catch (err) {
    console.error('\nTEST SUITE FAILED:', err);
    process.exit(1);
  }
}

main();
