"""A local, folder-based experiment tracker for ML training.

Example:
    >>> import nuboard as nb
    >>> with nb.init("my-project", config={"lr": 1e-3}) as run:
    ...     run.add_scalar({"loss": 0.5}, step=0)
"""

from __future__ import annotations

from importlib import metadata as _metadata
from typing import TYPE_CHECKING, Any

from ._meta import FORMAT_VERSION, NAME
from .artifacts import Artifact
from .cells import Audio, Image
from .figures import WaveformFigure
from .run import Run, add_artifact, get_artifact, init
from .timing import Timer

try:
    __version__ = _metadata.version(NAME)
# running from a source tree
except _metadata.PackageNotFoundError:  # pragma: no cover
    __version__ = "0.0.0"

if TYPE_CHECKING:
    import os
    from collections.abc import Sequence

    from .analysis import Project
    from .notebook import Viewer


def load(project: str, *, dir: str | None = None) -> Project:
    """Open a project (or any folder of runs) for analysis.

    Args:
        project: A project name, resolved the same way as in `init`, or the
            path of an existing folder of runs (a project, or a tree of
            projects).
        dir: Root folder holding the projects. Defaults to `$NUBOARD_DIR` or
            `./experiments`. When given, `project` is always treated as a name.

    Returns:
        A `Project` covering every run found under the folder.

    Example:
        >>> import nuboard as nb
        >>> project = nb.load("my-project")
        >>> losses = project.scalars("loss", group_by="config.lr")
    """
    from .analysis import Project

    return Project.open(project, dir=dir)


def show(
    target: Any = None,
    *,
    page: str | None = None,
    dir: str | os.PathLike[str] | None = None,
    height: int = 720,
    frame_ancestors: Sequence[str] = (),
) -> Viewer:
    """Show the viewer in a Jupyter cell; see `nuboard.notebook.show`.

    Example:
        >>> import nuboard as nb
        >>> run = nb.init("mnist")
        >>> nb.show(run)  # the run's charts, updating as it logs
    """
    from .notebook import show as _show

    return _show(
        target,
        page=page,
        dir=dir,
        height=height,
        frame_ancestors=frame_ancestors,
    )


__all__ = [
    "FORMAT_VERSION",
    "NAME",
    "Artifact",
    "Audio",
    "Image",
    "Run",
    "Timer",
    "WaveformFigure",
    "__version__",
    "add_artifact",
    "get_artifact",
    "init",
    "load",
    "show",
]
