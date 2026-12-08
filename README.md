# Depot CI Snapshot Action

Snapshot Depot CI filesystem changes and push filesystem snapshots to the Depot registry.

## Usage

```yaml
jobs:
  snapshot:
    runs-on: depot-ubuntu-latest
    steps:
      - uses: depot/snapshot-action@v1
        with:
          image: |
            orgid.registry.depot.dev/repo:latest
            orgid.registry.depot.dev/repo:1.1
          max-age: 2d
```

When `image` contains multiple refs, they must point to the same registry repository. This is multi-tag publishing, not multi-registry replication.

### Uploading in the background

The snapshot step normally lasts as long as the upload. With `background: true` it finishes once the disk is captured, and the upload runs while the job's next steps do. A later step with `wait: true` waits for the upload and fails the job if it failed:

```yaml
jobs:
  snapshot:
    runs-on: depot-ubuntu-latest
    steps:
      - uses: depot/snapshot-action@v1
        with:
          image: orgid.registry.depot.dev/repo:latest
          background: true
      - run: make test # runs while the snapshot uploads
      - uses: depot/snapshot-action@v1
        with:
          wait: true
```

Without the `wait` step, the job can end before the upload finishes, and then nothing is published. Changes made after the capture are not part of the snapshot. Only Hyperblock host-overlay runners finish early; on others the step still waits for the upload.

### Preventing certain environment variables to be captured in the snapshot

Some well-known secrets, API tokens, and secret prefixes are excluded from the snapshot by default. For the detailed list, see the [documentation](https://depot.dev/docs/ci/how-to-guides/custom-images#snapshot-a-sandbox-to-build-a-custom-image).

```yaml
jobs:
  snapshot:
    runs-on: depot-ubuntu-latest
    steps:
      - uses: depot/snapshot-action@v1
        with:
          image: orgid.registry.depot.dev/repo:tag
          env-mask: |
            MY_ENV
            MY_SUPER_SECRET_TOKEN
            API_TOKEN
```

## Inputs

| Input         | Required               | Default                 | Description                                                                                                                         |
| ------------- | ---------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `token`       | No                     | `''`                    | Depot API token used as registry password.                                                                                          |
| `image`       | **Yes**, unless `wait` | —                       | Full image reference, or newline-delimited refs in the same repository (e.g. `orgid.registry.depot.dev/repo:tag`)                   |
| `env-mask`    | No                     | `''`                    | Prevent certain environment variables from being persistend in the snapshot                                                         |
| `max-age`     | No                     | `''`                    | Optional snapshot tag TTL. Supports `s`, `m`, `h`, and `d` units, for example `2d` or `1h30m`.                                      |
| `upload-mode` | No                     | `oci-x-depot`           | Snapshot registry blob upload mode: `default`, `oci-out-of-order`, or `oci-x-depot`.                                                |
| `base`        | No                     | `/dev/vdb`              | Base block device                                                                                                                   |
| `upper`       | No                     | `/rw/.snap/upper`       | Upper directory for overlay                                                                                                         |
| `snapshot`    | No                     | `/rw/overlay:/rw/.snap` | Overlay:snap mapping                                                                                                                |
| `version`     | No                     | `latest`                | Snapshot binary version                                                                                                             |
| `background`  | No                     | `false`                 | Finish once the disk is captured and upload while the job goes on. See [Uploading in the background](#uploading-in-the-background). |
| `wait`        | No                     | `false`                 | Wait for an earlier step's background upload and fail if it failed. Needs no other input.                                           |

## License

MIT License - see [LICENSE](LICENSE) for details.
