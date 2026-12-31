### Fixed

- Use the saved GitHub run to track and stop site builds. If the start reply is lost, the Console checks for the run before resending the same build request. Only one run can claim the build (#2936).
