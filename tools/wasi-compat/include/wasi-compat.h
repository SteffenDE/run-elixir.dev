/* What git asks of POSIX that WASI preview 1 lacks, forced into each of
   its files (config.mak's -include): wasi-posix.h's declarations, and
   what git wants of stat, timers and sockets beyond them. A tool built
   with autoconf and gnulib takes wasi-posix.h alone, after its config.h
   (gnulib's replacement headers want config.h first). */
#pragma once
#include "wasi-posix.h"
/* stat, lstat and fstat with a mode's permission bits (stubs.c): WASI's
   have the type alone, and git takes a mode of S_IFDIR alone for a sparse
   index's directory, not a directory (a submodule's gitlink). Function-like,
   so that `struct stat` stays itself. */
struct stat;
int wasi_stat(const char *, struct stat *);
int wasi_lstat(const char *, struct stat *);
int wasi_fstat(int, struct stat *);
#define stat(path, st) wasi_stat(path, st)
#define lstat(path, st) wasi_lstat(path, st)
#define fstat(fd, st) wasi_fstat(fd, st)
/* The host's coroutines for start_async (run-command.c's WASI branch):
   one runs wasi_run_async(async) on a stack of its own (*stack, for the
   caller to free once it waited for the pid); the async that runs now
   (NULL: git's own); and ending it. */
pid_t wasi_async_start(void *async, void **stack);
void *wasi_async_current(void);
_Noreturn void wasi_async_exit(int code);

/* Signals beyond wasi-posix.h's (whose sigset_t signal.h then takes). */
#include <signal.h>
#define ITIMER_REAL 0

/* Sockets: the host's TCP (stubs.c; sys/socket.h and netdb.h here). */
#include <sys/socket.h>
#include <netdb.h>
