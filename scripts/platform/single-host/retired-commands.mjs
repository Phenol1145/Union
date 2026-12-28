// The frozen inventory also models the actual old extensions during rollback.
// Apply retirements only when projecting its entries onto the new host.
export function retiredCommand(moduleId, command) {
  return moduleId === 'unidata' && command === 'unidataset.rebuildVaultIndex';
}

export function currentHostCommands(pkg) {
  return (pkg.contributions?.commands || []).filter(entry => !retiredCommand(pkg.moduleId, entry.command));
}
