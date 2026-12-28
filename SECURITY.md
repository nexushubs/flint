# Execution limits and reporting

Flint is intended for local sketches and trusted code. The CLI executes synchronously with no timeout. A loop can run forever, and a program can exhaust memory. Use the default array bounds checks. The optional `--no-bounds` flag removes those checks and can produce incorrect reads and writes inside module memory.

The browser runs each program in a worker and terminates an unanswered load or frame after four seconds. Source parsing and compilation still run on the UI thread. The worker limits display to 16,777,216 pixels and 16,384 pixels per side. Each load or frame retains up to 600 printed lines or 65,536 UTF-16 units. The CLI caps uncompressed PNG scanlines at 256 MiB.

Linear memory grows up to 1 GiB per instance. Arrays and framebuffers use a bump allocator. Reuse buffers and restart the program to reclaim memory. These limits do not provide isolation for running arbitrary submissions on a shared server.

The playground keeps a draft locally when browser storage is available. Treat downloaded source files and compiled binaries as separate artifacts. The host must validate any external pointers supplied to exported functions.

For a suspected security issue, use the repository's private vulnerability reporting channel when available, or contact [Nexushubs Software](https://nexushubs.com) privately. Include affected versions, platform and a minimal reproduction. Omit sensitive details from public issues.
