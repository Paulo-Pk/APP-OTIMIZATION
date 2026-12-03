using Xunit;

// Several test suites exercise shared static backends (RegistryOptimizer.RegistryBackend,
// RegistryStateLedger, GameNetworkAcceleratorService.RegisteredRelayNodes) and Windows Registry keys.
// Running test collections sequentially eliminates cross-class parallel race conditions on CI runners.
[assembly: CollectionBehavior(DisableTestParallelization = true)]
