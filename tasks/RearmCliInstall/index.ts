import * as tl from 'azure-pipelines-task-lib/task';
import * as toolLib from 'azure-pipelines-tool-lib/tool';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as crypto from 'crypto';

// Default pinned ReARM CLI version shipped with this extension.
const DEFAULT_REARM_CLI_VERSION = '26.12.1';

// Hardcoded SHA256 digests for the default pinned version, keyed by
// platform-architecture suffix (e.g. 'linux-amd64'). These are the source of
// truth for verifying the downloaded archive — we do NOT trust a remote
// checksums file. To pin a different version, callers must supply the matching
// digest via the rearmCliSha256 input.
const DEFAULT_SHA256: Record<string, string> = {
    'darwin-amd64': '859fac71bbececc359c15144e721187f84c36de0519ebb43d16e1e7abf2a95e3',
    'darwin-arm64': '872992d7780d296494abd448edfbd457468cd1a2475954c0ac6a8ac80d8fc9bf',
    'freebsd-386': '3fc0a77ef7f1aad5ae02142f4bd72db6ef23f06023f6f098406984ff6930c17f',
    'freebsd-amd64': '665e02151835acf8183721892c4073d917977145cc5d02e5fd19801212f683ed',
    'freebsd-arm': 'c5402758622a4a277e85dc9c9b978a153ed5161392b66934260c2fb0e3684d41',
    'linux-386': '1e427262a058aaccca0024e3485cdeff321af062d8a2f51d6d3c27589c360076',
    'linux-amd64': '943454b7924cafe4302d3f1257490c22cb434a1f9b881fb3ceb1956f573d9a37',
    'linux-arm': 'ad0caabb51f3a3916e5f013b1e33a924a9daf69b837a94839d24b13fd14c114b',
    'linux-arm64': '5d07af31a6bfd4ac3eb31d64e53e472cd06dbe0e37a0e35f572e61f9971536fc',
    'openbsd-386': '6416775fb4257a5f41d1a7a8e749ada995f45bd105ffc3935c010775218dad5c',
    'openbsd-amd64': '9b8460be9f92bc418e1f1ed2c87476079c9fe3a4264803630ba1ecaad54692f2',
    'solaris-amd64': 'edb5fa6a48d0e00033df21b43d8bfa5951944d9f3817a0de5787407eb4bf5058',
    'windows-386': '0c0e3acb7cf6b361485c5c1fa45310a0e84dd50aed784eb8c9ffa7e51c957fed',
    'windows-amd64': '4ad8cde44a8553b001f2f1bc5c51848f18bf1a38c869210b83f7ca9eb6d297ea'
};

// Map Node.js platform/arch to ReARM CLI platform suffix
function getPlatformSuffix(): string {
    const platform = os.platform();
    const arch = os.arch();
    
    // Platform mapping
    let platformName: string;
    switch (platform) {
        case 'win32':
            platformName = 'windows';
            break;
        case 'darwin':
            platformName = 'darwin';
            break;
        case 'linux':
            platformName = 'linux';
            break;
        case 'freebsd':
            platformName = 'freebsd';
            break;
        case 'openbsd':
            platformName = 'openbsd';
            break;
        case 'sunos':
            platformName = 'solaris';
            break;
        default:
            throw new Error(`Unsupported platform: ${platform}`);
    }
    
    // Architecture mapping
    let archName: string;
    switch (arch) {
        case 'x64':
            archName = 'amd64';
            break;
        case 'ia32':
        case 'x32':
            archName = '386';
            break;
        case 'arm':
            archName = 'arm';
            break;
        case 'arm64':
            archName = 'arm64';
            break;
        default:
            throw new Error(`Unsupported architecture: ${arch}`);
    }
    
    // Validate supported combinations
    const supported: Record<string, string[]> = {
        'darwin': ['amd64'],
        'freebsd': ['386', 'amd64', 'arm'],
        'linux': ['386', 'amd64', 'arm', 'arm64'],
        'openbsd': ['386', 'amd64'],
        'solaris': ['amd64'],
        'windows': ['386', 'amd64']
    };
    
    if (!supported[platformName]?.includes(archName)) {
        throw new Error(`Unsupported platform/architecture combination: ${platformName}-${archName}`);
    }
    
    return `${platformName}-${archName}`;
}

// Calculate SHA256 hash of a file
function calculateSha256(filePath: string): string {
    const fileBuffer = fs.readFileSync(filePath);
    const hashSum = crypto.createHash('sha256');
    hashSum.update(fileBuffer);
    return hashSum.digest('hex');
}

async function run(): Promise<void> {
    try {
        const requestedVersion = (tl.getInput('rearmCliVersion', false) || DEFAULT_REARM_CLI_VERSION).trim();
        const userSha256 = (tl.getInput('rearmCliSha256', false) || '').trim().toLowerCase();

        // Determine platform and architecture
        const platform = os.platform();
        const arch = os.arch();
        const isWindows = platform === 'win32';

        console.log(`Platform: ${platform}`);
        console.log(`Architecture: ${arch}`);

        // Get platform suffix
        const platformSuffix = getPlatformSuffix();
        console.log(`Platform suffix: ${platformSuffix}`);

        // Resolve which version to install and which SHA256 digest to verify against.
        // - Default pinned version: verified against the hardcoded digest for the platform.
        // - Custom version override: a matching digest MUST be supplied via rearmCliSha256.
        // - Custom version WITHOUT a digest: warn and fall back to the default pinned
        //   version/digest, without breaking the pipeline.
        let rearmCliVersion = requestedVersion;
        let expectedHash: string;

        if (requestedVersion === DEFAULT_REARM_CLI_VERSION) {
            expectedHash = DEFAULT_SHA256[platformSuffix];
            if (!expectedHash) {
                throw new Error(`No hardcoded SHA256 digest is available for platform '${platformSuffix}' at version ${DEFAULT_REARM_CLI_VERSION}`);
            }
        } else if (userSha256) {
            // Custom override with an explicit digest — honor it.
            expectedHash = userSha256;
            console.log(`Using custom ReARM CLI version ${requestedVersion} with user-provided SHA256 digest`);
        } else {
            // Custom version requested without a digest — do not trust it. Fall back to
            // the default pinned version but keep the pipeline running.
            tl.error(`A custom rearmCliVersion ('${requestedVersion}') was requested without a corresponding rearmCliSha256 digest. ` +
                `Overriding the version requires pinning its SHA256 digest for supply-chain safety. ` +
                `Falling back to the default pinned version ${DEFAULT_REARM_CLI_VERSION}.`);
            rearmCliVersion = DEFAULT_REARM_CLI_VERSION;
            expectedHash = DEFAULT_SHA256[platformSuffix];
            if (!expectedHash) {
                throw new Error(`No hardcoded SHA256 digest is available for platform '${platformSuffix}' at version ${DEFAULT_REARM_CLI_VERSION}`);
            }
        }

        console.log(`ReARM CLI Version: ${rearmCliVersion}`);
        console.log(`Expected SHA256: ${expectedHash}`);

        // Construct download URL
        const baseUrl = `https://d7ge14utcyki8.cloudfront.net/rearm-download/${rearmCliVersion}`;
        const zipFileName = `rearm-${rearmCliVersion}-${platformSuffix}.zip`;
        const downloadUrl = `${baseUrl}/${zipFileName}`;

        console.log(`Download URL: ${downloadUrl}`);

        // Create rearm directory in Pipeline.Workspace or Agent.TempDirectory
        const workspacePath = tl.getVariable('Pipeline.Workspace') || tl.getVariable('Agent.TempDirectory') || os.tmpdir();
        const rearmDir = path.join(workspacePath, 'rearm');

        if (!fs.existsSync(rearmDir)) {
            fs.mkdirSync(rearmDir, { recursive: true });
        }

        console.log(`Rearm directory: ${rearmDir}`);

        // Download the zip file
        console.log('Downloading Rearm CLI...');
        const zipPath = await toolLib.downloadTool(downloadUrl, path.join(rearmDir, 'rearm.zip'));
        
        // Verify SHA256 hash
        console.log('Verifying SHA256 checksum...');
        const actualHash = calculateSha256(zipPath);
        console.log(`Actual SHA256: ${actualHash}`);
        
        if (actualHash !== expectedHash) {
            throw new Error(`SHA256 checksum mismatch! Expected: ${expectedHash}, Actual: ${actualHash}`);
        }
        console.log('SHA256 checksum verified successfully');
        
        // Extract the zip file
        console.log('Extracting Rearm CLI...');
        const extractedPath = await toolLib.extractZip(zipPath, rearmDir);
        
        // Determine executable path
        const exeName = isWindows ? 'rearm.exe' : 'rearm';
        const rearmExePath = path.join(rearmDir, exeName);
        
        // Set executable permissions on non-Windows platforms
        if (!isWindows) {
            fs.chmodSync(rearmExePath, '755');
        }
        
        // Verify the executable exists
        if (!fs.existsSync(rearmExePath)) {
            throw new Error(`Rearm CLI executable not found at: ${rearmExePath}`);
        }
        
        console.log(`Rearm CLI installed at: ${rearmExePath}`);
        
        // Set output variable for use in subsequent tasks
        tl.setVariable('RearmCli', rearmExePath, false, true);
        
        // Add to PATH for convenience
        tl.prependPath(rearmDir);
        
        tl.setResult(tl.TaskResult.Succeeded, `Rearm CLI ${rearmCliVersion} installed successfully`);
    } catch (err: any) {
        tl.setResult(tl.TaskResult.Failed, err.message || 'Unknown error occurred');
    }
}

run();
