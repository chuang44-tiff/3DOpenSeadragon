"""Allow running as `python -m script.data_pipeline`."""


def main():
    from .cli import convert
    convert()


main()
